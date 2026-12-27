import { expect, test, type Page } from "./frontend-coverage";
import { messages } from "../src/i18n";

/**
 * The voice surface is a projection of the Host's own transient UI union
 * (`unavailable | ready | listening | capturing | speaking`,
 * `tavern_browser_api/v1`). It is never microphone/open-mic consent: consent and
 * device choice live on the separate management voice-preference route, so the
 * client cannot and must not invent one.
 *
 * The failure this catches: the projection was only a coloured dot whose
 * meaning lived in a `title`, so a sighted player who does not hover could not
 * tell "ready" from "unavailable" at a glance and had no readable state at all.
 */
type ChatProbe = {
  setVoice(state: { state: "unavailable" | "ready" | "listening" | "capturing" | "speaking" } | null): void;
  voiceState(): string | null;
  voiceLabel(): string | null;
  voicePulse(): { animationName: string; animationDuration: string; transform: string } | null;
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

test("every voice state the Host publishes reaches the player as a readable label", async ({ page }) => {
  await openProbe(page);
  const labels = messages("en");
  const expected = [
    ["unavailable", labels.voiceUnavailable],
    ["ready", labels.voiceReady],
    ["listening", labels.voiceListening],
    ["capturing", labels.voiceCapturing],
    ["speaking", labels.voiceSpeaking],
  ] as const;

  for (const [state, label] of expected) {
    await page.evaluate((value) => window.chatProbe.setVoice({ state: value }), state);
    await expect(page.locator("[data-voice-state]")).toHaveAttribute("data-voice-state", state);
    const visible = await page.evaluate(() => window.chatProbe.voiceLabel());
    expect(visible).toBe(label);
    expect(visible).not.toBe(state);
    await expect(page.locator(".voice-status-label")).toBeVisible();
  }

  // No surface is projected when the snapshot carries no voice field at all.
  await page.evaluate(() => window.chatProbe.setVoice(null));
  await expect(page.locator("[data-voice-state]")).toHaveCount(0);
});

/**
 * The ready state's words may describe the voice lane; they may not ask the
 * player for an interaction this surface does not implement.
 *
 * Production reaches `ready` from the Host's one voice-surface producer
 * (`createVoiceSurfaceReader`): the gateway is authenticated, its provider is
 * ready, and no job is in flight - a reading about the companion's voice being
 * playable, not about a microphone. Nor is there anything here to press: the
 * voice element is a `<span role="status">`, `dialogue-web/src` contains no
 * `getUserMedia`, `MediaRecorder`, `AudioContext` or `AudioWorklet`, the browser
 * contract has no capture operation, and no product surface sends the gateway's
 * `ptt_start` (only `tools/run-windows-sensevoice-final-transcript-gate.mjs`
 * does). A label reading "press to talk" therefore pointed at a control that
 * does not exist - the failure this asserts against.
 */
test("the ready state never instructs an interaction this surface does not implement", async ({ page }) => {
  await openProbe(page);
  await page.evaluate(() => window.chatProbe.setVoice({ state: "ready" }));
  await expect(page.locator("[data-voice-state]")).toHaveAttribute("data-voice-state", "ready");
  const label = (await page.evaluate(() => window.chatProbe.voiceLabel())) ?? "";

  for (const instruction of ["press", "talk", "speak", "按", "说话"]) {
    expect(label.toLowerCase(), `the ready label instructs "${instruction}"`).not.toContain(instruction);
  }
  // The voice element is a state reading with nothing to press: not a button, and
  // not inside one. A control that looked pressable would be the same lie.
  const pressable = await page
    .locator("[data-voice-state]")
    .evaluate((node) => node.closest("button, [role=button]") !== null);
  expect(pressable, "the voice element is a status reading, not a control").toBe(false);
});

/**
 * The mic's recording-state question, answered honestly.
 *
 * The playback halo is keyed to `speaking` alone: `ready` is the idle voice
 * lane, and `listening`/`capturing` are transient UI surface projections (never
 * microphone/open-mic consent) that render their labelled Mic without inventing
 * a browser-side recording animation. The Host's one production reader emits
 * only `ready` and `speaking` today.
 *
 * The failure this catches: a halo driven by the browser's own MediaRecorder or
 * by a client-side "recording" flag, which would show a player a state the Host
 * never confirmed; and an animation that ignores `prefers-reduced-motion`, which
 * leaves a strobe running for a player who asked for no motion.
 */
test("the mic halo is keyed to the Host's speaking state alone and stops under reduced motion", async ({ page }) => {
  await openProbe(page);

  // States the Host can publish but which are not companion playback carry no
  // halo: `ready` is the idle lane, and `listening`/`capturing` stay labelled.
  for (const state of ["ready", "listening", "capturing"] as const) {
    await page.evaluate((value) => window.chatProbe.setVoice({ state: value }), state);
    await expect(page.locator("[data-voice-state]")).toHaveAttribute("data-voice-state", state);
    expect(await page.locator("[data-voice-pulse]").count()).toBe(0);
    expect(await page.evaluate(() => window.chatProbe.voicePulse())).toBeNull();
  }

  await page.evaluate(() => window.chatProbe.setVoice({ state: "unavailable" }));
  expect(await page.locator("[data-voice-pulse]").count()).toBe(0);

  // The Host's one active-audio reading is the halo's only trigger, and the
  // motion is a real computed animation rather than a class name.
  await page.evaluate(() => window.chatProbe.setVoice({ state: "speaking" }));
  await expect(page.locator("[data-voice-state]")).toHaveAttribute("data-voice-state", "speaking");
  await expect(page.locator("[data-voice-pulse]")).toHaveCount(1);
  const pulse = await page.evaluate(() => window.chatProbe.voicePulse());
  expect(pulse?.animationName).toBe("voice-pulse-ring");
  expect(pulse?.animationDuration).toBe("1.6s");
  expect(pulse?.transform).not.toBe("none");

  // prefers-reduced-motion removes the motion entirely; the state and its label
  // are not the motion, so they stay.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => window.chatProbe.voicePulse());
  expect(reduced?.animationName).toBe("none");
  await expect(page.locator("[data-voice-pulse]")).toHaveCount(1);
  expect(await page.evaluate(() => window.chatProbe.voiceLabel())).toBe(messages("en").voiceSpeaking);
});
