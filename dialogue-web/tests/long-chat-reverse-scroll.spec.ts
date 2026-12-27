import { join } from "node:path";
import { expect, test } from "./frontend-coverage";
import { draft, handle, jsonOk, root, token } from "./composed-reference-game-fixtures";

function makeMessage(order: number) {
  const isCompanion = order % 2 === 0;
  return {
    handle: Buffer.alloc(32, order + 1).toString("base64url"),
    role: isCompanion ? ("companion" as const) : ("player" as const),
    text: isCompanion
      ? `第 ${order + 1} 段 · 她把灯盏往窗边挪了半寸，木桌上落下安静的暖光。雨点敲着瓦片，窗缝里飘进一点湿润的松木香。`
      : `第 ${order + 1} 条 · 我听见了，先把湿披风搭在椅背上，等茶凉一点再继续聊今天的安排。`,
    locale: "und" as const,
    order,
    revision: 1,
  };
}

test("long chat renders flush right-edge scrollbar, fetches older messages on scroll-up without page switching, and jumps to bottom", async ({
  page,
}) => {
  const allMessages = Array.from({ length: 80 }, (_, order) => makeMessage(order));
  const initialSlice = allMessages.slice(20);
  const olderRequests: string[] = [];
  const composedRoot = {
    ...root,
    chat: {
      ...root.chat,
      chat: {
        ...root.chat.chat,
        title: "长篇酒馆漫谈",
        transcript: initialSlice,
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
  await page.route(`**/api/tavern/v1/chats/${handle}/messages**`, (route) => {
    const reqUrl = new URL(route.request().url());
    olderRequests.push(reqUrl.search);
    const before = Number(reqUrl.searchParams.get("before"));
    const limit = Number(reqUrl.searchParams.get("limit"));
    const eligible = allMessages.filter((m) => m.order < before);
    const slice = eligible.slice(Math.max(0, eligible.length - limit));
    const hasMore = eligible.length > slice.length;
    return route.fulfill(
      jsonOk({
        apiVersion: 1,
        chatHandle: handle,
        messages: slice,
        nextBefore: hasMore && slice.length > 0 ? slice[0]!.order : null,
        hasMore,
        totalCount: allMessages.length,
      }),
    );
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();
  await expect(page.locator(".message-list > li.message")).toHaveCount(60);
  await expect(page.getByTestId("timeline-jump-bottom")).toBeHidden();

  const metrics = await page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>(".timeline")!;
    const rect = timeline.getBoundingClientRect();
    const listRect = document.querySelector<HTMLElement>(".message-list")!.getBoundingClientRect();
    return {
      rightGap: Math.round(window.innerWidth - rect.right),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      listWidth: Math.round(listRect.width),
      scrollable: timeline.scrollHeight > timeline.clientHeight,
    };
  });
  expect(metrics.rightGap, "scrollbar container must sit flush against right viewport edge").toBe(0);
  expect(metrics.docOverflow, "page must not overflow horizontally").toBe(0);
  expect(metrics.listWidth, "reading column stays centered and bounded").toBeLessThanOrEqual(820);
  expect(metrics.scrollable, "60 messages must overflow the viewport height").toBe(true);

  const shotDir = process.env.LONG_CHAT_SCREENSHOT_DIR;
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, "long-chat-1440-bottom.png") });
  }

  // Scroll up past 200 px (not to top yet) and verify the Jump to Bottom pill appears.
  await page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>(".timeline")!;
    timeline.scrollTop = Math.max(400, timeline.scrollHeight - timeline.clientHeight - 480);
  });
  const jumpButton = page.getByTestId("timeline-jump-bottom");
  await expect(jumpButton).toBeVisible();
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, "long-chat-1440-scrolled-up.png") });
  }

  // Scroll to top to trigger additive reverse pagination (no page switching).
  const beforePrependHeight = await page.evaluate(() => document.querySelector<HTMLElement>(".timeline")!.scrollHeight);
  await page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>(".timeline")!;
    timeline.scrollTop = 20;
  });
  await expect(page.locator(".message-list > li.message")).toHaveCount(80);
  expect(olderRequests.length).toBe(1);
  expect(olderRequests[0]).toContain("before=20");
  expect(olderRequests[0]).toContain("limit=60");

  const afterPrepend = await page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>(".timeline")!;
    const firstText = document.querySelector(".message-list > li.message")?.textContent ?? "";
    const lastText = document.querySelector(".message-list > li.message:last-child")?.textContent ?? "";
    return { scrollHeight: timeline.scrollHeight, scrollTop: timeline.scrollTop, firstText, lastText };
  });
  expect(afterPrepend.scrollHeight).toBeGreaterThan(beforePrependHeight);
  expect(afterPrepend.scrollTop, "viewport must stay anchored instead of snapping back to top").toBeGreaterThan(100);
  expect(afterPrepend.firstText).toContain("第 1 段");
  expect(afterPrepend.lastText).toContain("第 80 条");

  if (shotDir) {
    await page.setViewportSize({ width: 400, height: 800 });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(shotDir, "long-chat-400-scrolled-up.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await jumpButton.click();
  await expect(jumpButton).toBeHidden();
});
