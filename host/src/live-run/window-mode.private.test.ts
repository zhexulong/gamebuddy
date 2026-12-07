import assert from "node:assert/strict";
import test from "node:test";

import {
  isLiveRunWindowMode,
  normalizeLiveRunWindowMode,
  shouldCaptureWindowEvidence,
  windowModeEnvironment,
  windowModeToStyle,
} from "./window-mode.js";

test("windowModeToStyle maps every declared window mode to its native style", () => {
  assert.equal(windowModeToStyle("background"), "Hidden");
  assert.equal(windowModeToStyle("minimized"), "Minimized");
  assert.equal(windowModeToStyle("visible"), "Normal");
  assert.equal(windowModeToStyle("foreground"), "Normal");
});

test("shouldCaptureWindowEvidence is true only for a window the OS actually shows", () => {
  assert.equal(shouldCaptureWindowEvidence("visible"), true);
  assert.equal(shouldCaptureWindowEvidence("foreground"), true);
  assert.equal(shouldCaptureWindowEvidence("minimized"), true);
  assert.equal(shouldCaptureWindowEvidence("background"), false);
});

test("windowModeEnvironment returns a frozen object carrying the exact mode", () => {
  for (const mode of ["visible", "foreground", "minimized", "background"] as const) {
    const environment = windowModeEnvironment(mode);
    assert.ok(Object.isFrozen(environment));
    assert.equal(environment.GAMEBUDDY_WINDOW_MODE, mode);
    assert.deepEqual(environment, { GAMEBUDDY_WINDOW_MODE: mode });
  }
});

test("isLiveRunWindowMode accepts only the modes the contract declares", () => {
  for (const mode of ["visible", "foreground", "minimized", "background"] as const) {
    assert.equal(isLiveRunWindowMode(mode), true);
  }
  assert.equal(isLiveRunWindowMode("foregrounded"), false);
  assert.equal(isLiveRunWindowMode(""), false);
  assert.equal(isLiveRunWindowMode(undefined), false);
  assert.equal(isLiveRunWindowMode(null), false);
  assert.equal(isLiveRunWindowMode(42), false);
  assert.equal(isLiveRunWindowMode({ hidden: true }), false);
});

test("normalizeLiveRunWindowMode fails closed on invalid or missing input", () => {
  assert.equal(normalizeLiveRunWindowMode("background"), "background");
  assert.equal(normalizeLiveRunWindowMode("visible"), "visible");
  assert.equal(normalizeLiveRunWindowMode("foreground"), "foreground");
  assert.equal(normalizeLiveRunWindowMode("minimized"), "minimized");
  assert.throws(() => normalizeLiveRunWindowMode("foregrounded"), TypeError);
  // `hidden` left the contract: the same hidden window with rendering still burning.
  assert.throws(() => normalizeLiveRunWindowMode("hidden"), TypeError);
  assert.throws(() => normalizeLiveRunWindowMode(""), TypeError);
  assert.throws(() => normalizeLiveRunWindowMode(undefined), TypeError);
});
