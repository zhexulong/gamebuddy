import { expect, test, type Page } from "./frontend-coverage";

/**
 * The message-level chat mutations' busy presentation, mounted.
 *
 * This is the presentation contract the shell's single-flight guard projects:
 * while a chat mutation (`chatMutation` in `ComposedReferenceGameApp`) is in
 * flight for one message, that message's own variant swipe, opening choice and
 * regenerate controls are disabled and the row is marked busy; when the mutation
 * settles the row returns to idle. The probe drives `Timeline`'s `pending` prop
 * exactly as the shell drives it, so these assertions pin the same selectors the
 * shell's `data-pending`/`aria-busy` outputs feed.
 *
 * The failure each assertion catches:
 *
 * 1. `marks the mutated message busy and disables its controls` - while a
 *    swipe/regenerate is in flight the row must say so (a double click must not
 *    be able to issue a second command, and the control must not look idle).
 *    Without the `pending` projection the row stays enabled and no busy state
 *    exists, so a second click is silently admitted.
 * 2. `issues one command under a double activation` - dispatched at the shell
 *    layer this is the single-flight latch (the working tree's
 *    `chatMutationRef`); at this presentation layer it pins that the busy row
 *    is the *only* row that goes busy, so a pending mutation on one variant
 *    never disables the regenerate affordance of another message.
 * 3. `a settled mutation restores the controls and clears the busy marker` -
 *    without the `finally` this would stay busy forever and the player could
 *    never act again.
 * 4. `renders the busy state, not just the busy attribute` - the row carrying
 *    `data-pending` and a disabled button is the shell's *label*; if no rule
 *    consumes it the player sees a dead click and no feedback at all. This
 *    asserts the computed animation the attribute is supposed to produce, so
 *    the two cannot drift apart.
 * 5. `offers regeneration on the transcript's last companion row, and nowhere
 *    else` - the control re-asks the last thing the player said, so it needs a
 *    player turn to re-ask: the Host's own `regenerate` refuses a reply with no
 *    player row before it. On a middle reply it appended an unrelated pair at the
 *    tail, and on the opening it appended the literal "\u8bf7\u7ee7\u7eed". It is
 *    therefore offered on one row only, and a transcript that offers it anywhere
 *    else is the defect.
 * 6. `the opening switcher reports its own mutation in flight` and 7. `a pending
 *    mutation on one message never disables another message's switcher` - the
 *    same `data-pending`/`aria-busy` projection for the new-chat opening choice
 *    (`chat.opening`): the row that is mutating says so and disables its own
 *    switcher, and no other row's switcher is collateral damage.
 * 8. `renders the opening switcher's busy state` - the same animation contract
 *    on the opening choice's own row.
 *
 * Every journey here builds a real conversation through `setConversation`: the
 * all-companion shortcut of `setTranscript` is a renderer fixture, and a
 * companion message at index zero is exactly the opening.
 */

// The busy treatment is motion, and the assertion below is about that motion, so
// the emulated preference is pinned rather than inherited from the host.
test.use({ reducedMotion: "no-preference" });
const CONVERSATION = [
  { role: "player" as const, text: "Where are we?" },
  { role: "companion" as const, text: "A varianted reply." },
];
type ChatProbe = {
  setTranscript(texts: readonly string[]): void;
  setConversation(entries: readonly Readonly<{ role: "player" | "companion"; text: string }>[]): void;
  setPreview(text: string | null): void;
  /** The shell's `isGenerating`, exactly as ChatSurface hands it to the timeline. */
  setTurnInFlight(value: boolean): void;
  /** Every regeneration this probe asked the shell for, in order. */
  regenerateCalls(): readonly string[];
  resetRegenerateCalls(): void;
  setVoice(state: { state: "unavailable" | "ready" | "listening" | "capturing" | "speaking" } | null): void;
  setPending(pending: { kind: "swipe" | "regenerate" | "opening"; handle: string } | null): void;
  withSwipes(handle: string, text: string): void;
  withOpening(handle: string, text: string): void;
  pendingAttrs(
    handle: string,
  ):
    | {
        ariaBusy: string | null;
        dataPending: string | null;
        swipeDisabled: boolean;
        switcherDisabled: boolean;
        regenerateDisabled: boolean;
      }
    | null;
  voiceState(): string | null;
  voiceLabel(): string | null;
  bubbleHtml(handle: string): string | null;
  pendingAnimation(
    handle: string,
  ): { animationName: string; animationDuration: string; transitionDuration: string } | null;
  textReads(handle: string): number;
  totalTextReads(): number;
  resetTextReads(): void;
};

declare global {
  interface Window {
    chatProbe: ChatProbe;
  }
}

async function openProbe(page: Page): Promise<void> {
  await page.goto("/tests/chat-surface-probe.html");
  await page.waitForFunction(() => window.chatProbe !== undefined);
}

test("marks the mutated message busy and disables its controls while a mutation is in flight", async ({ page }) => {
  await openProbe(page);
  await page.evaluate((entries) => window.chatProbe.setConversation(entries), CONVERSATION);
  await page.evaluate(() => window.chatProbe.withSwipes("h1", "A varianted reply."));

  // Idle: the swipe controls exist (the message carries variants) and are
  // enabled, and the row is not busy.
  let attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(attrs).not.toBeNull();
  expect(attrs?.ariaBusy).toBeNull();
  expect(attrs?.dataPending).toBeNull();
  expect(attrs?.swipeDisabled).toBe(false);
  expect(attrs?.regenerateDisabled).toBe(false);

  // A swipe in flight: the row says so, and its own controls are disabled.
  await page.evaluate(() => window.chatProbe.setPending({ kind: "swipe", handle: "h1" }));
  attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(attrs?.ariaBusy).toBe("true");
  expect(attrs?.dataPending).toBe("swipe");
  expect(attrs?.swipeDisabled).toBe(true);
  expect(attrs?.regenerateDisabled).toBe(true);

  // A regenerate in flight is the same projection with its own kind.
  await page.evaluate(() => window.chatProbe.setPending({ kind: "regenerate", handle: "h1" }));
  attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(attrs?.ariaBusy).toBe("true");
  expect(attrs?.dataPending).toBe("regenerate");
  expect(attrs?.swipeDisabled).toBe(true);
  expect(attrs?.regenerateDisabled).toBe(true);
});

test("a pending mutation on one message never disables another message's controls", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.setTranscript(["First.", "Second."]));
  await page.evaluate(() => window.chatProbe.withSwipes("h0", "First."));
  await page.evaluate(() => window.chatProbe.withSwipes("h1", "Second."));

  await page.evaluate(() => window.chatProbe.setPending({ kind: "swipe", handle: "h0" }));

  // h0 is busy and disabled...
  const first = await page.evaluate(() => window.chatProbe.pendingAttrs("h0"));
  expect(first?.ariaBusy).toBe("true");
  expect(first?.swipeDisabled).toBe(true);
  // ...h1 stays idle and fully operable (the regenerate affordance of another
  // variant is not collateral damage).
  const second = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(second?.ariaBusy).toBeNull();
  expect(second?.swipeDisabled).toBe(false);
  expect(second?.regenerateDisabled).toBe(false);
});

test("a settled mutation clears the busy marker and restores the controls", async ({ page }) => {
  await openProbe(page);
  await page.evaluate((entries) => window.chatProbe.setConversation(entries), CONVERSATION);
  await page.evaluate(() => window.chatProbe.withSwipes("h1", "A varianted reply."));

  await page.evaluate(() => window.chatProbe.setPending({ kind: "swipe", handle: "h1" }));
  await expect(page.locator("li[data-handle='h1']")).toHaveAttribute("data-pending", "swipe");

  // The mutation resolves (the shell's reread + finally):
  await page.evaluate(() => window.chatProbe.setPending(null));
  const attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(attrs?.ariaBusy).toBeNull();
  expect(attrs?.dataPending).toBeNull();
  expect(attrs?.swipeDisabled).toBe(false);
  expect(attrs?.regenerateDisabled).toBe(false);
});
/**
 * The failure: the shell's `data-pending` projection is a label, and a label
 * with no rendering is exactly the "did my click do anything" surface the
 * reviewer reported. The attribute alone cannot catch that - this pairs it with
 * the computed animation the attribute is supposed to produce, so removing the
 * style while keeping the attribute fails.
 */
test("renders the busy state, not just the busy attribute", async ({ page }) => {
  await openProbe(page);
  await page.evaluate((entries) => window.chatProbe.setConversation(entries), CONVERSATION);
  await page.evaluate(() => window.chatProbe.withSwipes("h1", "A varianted reply."));

  // Idle: the bubble carries no pending animation.
  const idle = await page.evaluate(() => window.chatProbe.pendingAnimation("h1"));
  expect(idle?.animationName).toBe("none");

  await page.evaluate(() => window.chatProbe.setPending({ kind: "regenerate", handle: "h1" }));
  await expect(page.locator("li[data-handle='h1']")).toHaveAttribute("data-pending", "regenerate");

  const busy = await page.evaluate(() => window.chatProbe.pendingAnimation("h1"));
  expect(busy?.animationName).toContain("message-pending-breathe");
  expect(busy?.animationDuration).not.toBe("0s");
  expect(busy?.transitionDuration).not.toBe("0s");
  // The control that was clicked swaps its glyph for a spinner, so the busy
  // state is read on the control itself and not only on the bubble.
  await expect(page.locator("li[data-handle='h1'] .regenerate-btn .message-spinner")).toHaveCount(1);

  // Settling removes the animation again.
  await page.evaluate(() => window.chatProbe.setPending(null));
  const settled = await page.evaluate(() => window.chatProbe.pendingAnimation("h1"));
  expect(settled?.animationName).toBe("none");
});

/**
 * The regenerate affordance's own placement.
 *
 * Regenerate is the swipe's presentation twin applied to the line she answered: it re-asks one player
 * line and re-writes ONE reply at that reply's own position (`commit_variant` appends a variant to that
 * row and rewrites that row only), which the product records as one presentation
 * (`design/tasks/active/frontend-functional-alignment-inventory.md`: "重新生成 | 同 swipe(表现层)"). So it
 * is offered wherever the pager is: on every companion row a player line stands before.
 *
 * The failure each direction catches: an opening (or a reply with no player line above it) carrying a
 * control whose click would append a NEW tail turn - on the opening the literal "\u8bf7\u7ee7\u7eed", on a
 * middle reply an unrelated pair attached to the bottom of a conversation that never asked for it, which
 * is what this control really did while it was a plain new turn - and, at the other end, a player left
 * with no way forward at all after a turn that produced no reply, or with a historical reply that could
 * only be re-rolled by rewinding it away.
 */
test("offers regeneration on every companion row a player line stands before", async ({ page }) => {
  await openProbe(page);
  const offered = async (): Promise<string[]> =>
    await page.evaluate(() =>
      [...document.querySelectorAll("li[data-handle]")]
        .filter((row) => row.querySelector(".regenerate-btn") !== null)
        .map((row) => row.getAttribute("data-handle") ?? ""),
    );

  // The probe's model updates are React renders, so every reading here polls: a query that ran one
  // commit early would read the PREVIOUS shape's answer and call it the new shape's.
  const offeredIs = async (expected: readonly string[], why: string): Promise<void> => {
    await expect.poll(offered, { message: why }).toEqual([...expected]);
  };

  // A chat that opened on its greeting: the opening is the whole transcript, and
  // there is no player turn for the control to repeat. It stays that way once the
  // turn has settled - the greeting is not a line anybody can be answered for.
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "companion", text: "The morning light comes over the ridge." },
  ]));
  await offeredIs([], "a settled greeting carries no control either");
  await page.evaluate(() => window.chatProbe.setTurnInFlight(false));
  // The shape is awaited, so "nothing is offered" cannot be the previous shape's answer.
  await expect(page.locator("li[data-handle]")).toHaveCount(1);
  await offeredIs([], "a settled greeting carries no control either");

  // A settled turn: the companion row at the tail carries it.
  await page.evaluate(() => window.chatProbe.setTurnInFlight(true));
  await page.evaluate((entries) => window.chatProbe.setConversation(entries), CONVERSATION);
  await offeredIs(["h1"], "the settled tail reply is a target");

  // A turn in flight: the transcript ends on the player's own line, and nothing
  // is offered - the previous reply's control would be a second, refused command,
  // and the live turn may still answer this line itself.
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "player", text: "Where are we?" },
    { role: "companion", text: "A varianted reply." },
    { role: "player", text: "And then?" },
  ]));
  await expect(page.locator("li[data-handle]")).toHaveCount(3);
  await offeredIs([], "a live turn is not a target");

  // A MIDDLE reply carries it too, once nothing is in flight: re-asking it re-writes that one reply in
  // place and leaves the exchange after it exactly where it is. Both rows offer it, and the press names
  // the row it belongs to rather than the transcript's tail.
  await page.evaluate(() => window.chatProbe.setTurnInFlight(false));
  await page.evaluate(() => window.chatProbe.resetRegenerateCalls());
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "player", text: "Where are we?" },
    { role: "companion", text: "A first reply." },
    { role: "player", text: "And then?" },
    { role: "companion", text: "A second reply." },
  ]));
  await offeredIs(["h1", "h3"], "every reply with a player line before it is a target");
  await page.locator('li[data-handle="h1"] .regenerate-btn').click();
  expect(await page.evaluate(() => window.chatProbe.regenerateCalls())).toEqual(["h1"]);

  // While a turn runs, a historical row waits: the Host refuses a second turn, so a control there could
  // only ever be refused. The settled tail is unaffected by the fact (a transcript that ends on her reply
  // has no turn in flight in the first place).
  await page.evaluate(() => window.chatProbe.setTurnInFlight(true));
  await offeredIs(["h3"], "a historical row waits for the turn to settle");
  await page.evaluate(() => window.chatProbe.setTurnInFlight(false));

  // A transcript that ends on her reply with no player row anywhere - the shape a
  // deleted player line leaves - is refused by the Host for want of a line to
  // re-ask (`chat_regenerate_anchor_unavailable`), so the surface offers nothing.
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "companion", text: "An opening greet." },
    { role: "companion", text: "A reply with no player line before it." },
  ]));
  await expect(page.locator("li[data-handle]")).toHaveCount(2);
  await offeredIs([], "a reply with no player line above it carries nothing");
});

/**
 * The dead end a turn that produced no reply leaves.
 *
 * The player's own line is the transcript's tail - acceptance wrote it before the provider ran, and
 * a failed or stopped turn keeps it - so the only way forward used to be retyping the message, which
 * appends the same words a second time. The Host accepts that line as a regeneration target once the
 * turn is terminal, and refuses it while one may still answer it; the surface has to say the same
 * two things. `setTurnInFlight` is the shell's `isGenerating`, handed to the timeline exactly as
 * ChatSurface hands it over.
 */
test("a turn that settled without a reply offers regeneration on the player's own line", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.resetRegenerateCalls());
  const offered = async (): Promise<string[]> =>
    await page.evaluate(() =>
      [...document.querySelectorAll("li[data-handle]")]
        .filter((row) => row.querySelector(".regenerate-btn") !== null)
        .map((row) => row.getAttribute("data-handle") ?? ""),
    );

  // The shape a failed turn leaves: her opening, then the player's line, then nothing.
  const FAILED = [
    { role: "companion" as const, text: "An opening greet." },
    { role: "player" as const, text: "Where are we?" },
  ];
  await page.evaluate((entries) => window.chatProbe.setConversation(entries), FAILED);
  // While the turn runs, her reply may still answer that line: no control.
  await page.evaluate(() => window.chatProbe.setTurnInFlight(true));
  expect(await offered(), "a live turn is not a target").toEqual([]);

  // The turn settles without a reply: the player's own line is now the target.
  await page.evaluate(() => window.chatProbe.setTurnInFlight(false));
  expect(await offered()).toEqual(["h1"]);

  // Pressing it asks the shell to regenerate THAT row - not a neighbour, not the opening.
  await page.locator('li[data-handle="h1"] .regenerate-btn').click();
  expect(await page.evaluate(() => window.chatProbe.regenerateCalls())).toEqual(["h1"]);

  // It narrates the same operation the reply row does, so it wears the same word and sits in the row's
  // own strip rather than in a second row of buttons under it.
  await expect(page.locator('li[data-handle="h1"] .regenerate-btn .action-word')).toHaveText("Regenerate");
  await expect(page.locator('li[data-handle="h1"] .message-actions .regenerate-btn')).toHaveCount(1);

  // A turn settles and her reply lands: the line is answered, so the control moves to her reply and
  // the player's row offers it no longer.
  await page.evaluate(() =>
    window.chatProbe.setConversation([
      { role: "companion", text: "An opening greet." },
      { role: "player", text: "Where are we?" },
      { role: "companion", text: "On the pier." },
    ]),
  );
  // The rerender the probe schedules is a React update, so the third row is awaited rather than assumed:
  // a query that ran against the two-row DOM would read the previous shape's answer.
  await expect(page.locator("li[data-handle]")).toHaveCount(3);
  expect(await offered()).toEqual(["h2"]);
});

/**
 * The new-chat opening choice (`chat.opening`) drives the same busy projection through the same
 * `.swipe-btn` pair, so its own row is pinned here rather than left to the placement rule above.
 */
test("the opening switcher reports its own mutation in flight and clears it when it settles", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "companion", text: "The lantern over the porch is still lit." },
  ]));
  await page.evaluate(() => window.chatProbe.withOpening("h0", "The lantern over the porch is still lit."));

  // The opening choice is open, so its own switcher is offered and idle.
  await expect(page.locator(".swipe-controls")).toHaveCount(1);
  await expect(page.locator(".swipe-indicator")).toHaveText("Default 1/2");
  let attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h0"));
  expect(attrs).not.toBeNull();
  expect(attrs?.ariaBusy).toBeNull();
  expect(attrs?.dataPending).toBeNull();
  expect(attrs?.switcherDisabled).toBe(false);

  // The choice is in flight: the row says so and its own switcher is disabled.
  await page.evaluate(() => window.chatProbe.setPending({ kind: "opening", handle: "h0" }));
  attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h0"));
  expect(attrs?.ariaBusy).toBe("true");
  expect(attrs?.dataPending).toBe("opening");
  expect(attrs?.switcherDisabled).toBe(true);

  // Settling clears both.
  await page.evaluate(() => window.chatProbe.setPending(null));
  attrs = await page.evaluate(() => window.chatProbe.pendingAttrs("h0"));
  expect(attrs?.ariaBusy).toBeNull();
  expect(attrs?.dataPending).toBeNull();
  expect(attrs?.switcherDisabled).toBe(false);
});

test("a pending mutation on one message never disables another message's switcher", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.setTranscript(["First.", "Second."]));
  await page.evaluate(() => window.chatProbe.withOpening("h0", "First."));
  await page.evaluate(() => window.chatProbe.withOpening("h1", "Second."));
  await expect(page.locator(".swipe-controls")).toHaveCount(2);

  await page.evaluate(() => window.chatProbe.setPending({ kind: "opening", handle: "h0" }));

  // h0 is busy and disabled...
  const first = await page.evaluate(() => window.chatProbe.pendingAttrs("h0"));
  expect(first?.ariaBusy).toBe("true");
  expect(first?.switcherDisabled).toBe(true);
  // ...h1 stays idle and fully operable.
  const second = await page.evaluate(() => window.chatProbe.pendingAttrs("h1"));
  expect(second?.ariaBusy).toBeNull();
  expect(second?.switcherDisabled).toBe(false);
});

/**
 * The same "label with no rendering" failure, on the opening choice's own row: the attribute
 * alone cannot catch a missing rule, so this pairs it with the computed animation.
 */
test("renders the opening switcher's busy state, not just the busy attribute", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.setConversation([
    { role: "companion", text: "The lantern over the porch is still lit." },
  ]));
  await page.evaluate(() => window.chatProbe.withOpening("h0", "The lantern over the porch is still lit."));

  const idle = await page.evaluate(() => window.chatProbe.pendingAnimation("h0"));
  expect(idle?.animationName).toBe("none");

  await page.evaluate(() => window.chatProbe.setPending({ kind: "opening", handle: "h0" }));
  await expect(page.locator("li[data-handle='h0']")).toHaveAttribute("data-pending", "opening");

  const busy = await page.evaluate(() => window.chatProbe.pendingAnimation("h0"));
  expect(busy?.animationName).toContain("message-pending-breathe");
  expect(busy?.animationDuration).not.toBe("0s");
  expect(busy?.transitionDuration).not.toBe("0s");

  // Settling removes the animation again.
  await page.evaluate(() => window.chatProbe.setPending(null));
  const settled = await page.evaluate(() => window.chatProbe.pendingAnimation("h0"));
  expect(settled?.animationName).toBe("none");
});
