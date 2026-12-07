/**
 * Single-authority window-shape contract for Stardew launches. This module is
 * the only place the live-run window mode vocabulary is defined; both the live-run harness
 * (tools/) and the production runtime consume it. It must stay pure TypeScript
 * with zero imports (no node:*, no games/*, no external dependencies).
 */
import { LIVE_RUN_WINDOW_MODES, type LiveRunWindowMode } from "./live-run-window-modes.generated.js";

export { LIVE_RUN_WINDOW_MODES, type LiveRunWindowMode };

/** Stardew-facing alias of the generic live-run window mode vocabulary. */
export type StardewWindowMode = LiveRunWindowMode;

/** True when the value is exactly one of the live-run window modes the contract declares. */
export function isLiveRunWindowMode(value: unknown): value is LiveRunWindowMode {
  return typeof value === "string" && (LIVE_RUN_WINDOW_MODES as readonly string[]).includes(value);
}

/**
 * Normalizes a raw CLI/env string into a live-run window mode, failing closed
 * on invalid or missing input so PowerShell fixtures (T4) and gate configs (T5)
 * cannot inject an unknown window shape.
 */
export function normalizeLiveRunWindowMode(value: string | undefined): LiveRunWindowMode {
  if (value !== undefined && isLiveRunWindowMode(value)) return value;
  throw new TypeError(`invalid_live_run_window_mode:${value === undefined ? "undefined" : JSON.stringify(value)}`);
}

/**
 * Maps a window mode to the native process window style ("Normal" | "Minimized" | "Hidden").
 *
 * `background` is the only hidden mode: it hides the window AND makes the Mod skip GPU rendering, so the older `hidden`
 * member - the same hidden window with rendering still burning - was removed from the contract rather than left as a
 * second spelling nobody should choose.
 */
function assertNeverMode(value: never): never {
  throw new Error(`unhandled window mode: ${String(value)}`);
}

export function windowModeToStyle(mode: StardewWindowMode): "Normal" | "Minimized" | "Hidden" {
  switch (mode) {
    case "background":
      return "Hidden";
    case "minimized":
      return "Minimized";
    case "visible":
    case "foreground":
      return "Normal";
    default:
      return assertNeverMode(mode);
  }
}

/** Whether window evidence can be captured: only a window the OS is actually showing. */
export function shouldCaptureWindowEvidence(mode: StardewWindowMode): boolean {
  switch (mode) {
    case "visible":
    case "foreground":
    case "minimized":
      return true;
    case "background":
      return false;
    default:
      return assertNeverMode(mode);
  }
}

/** Environment variables that carry the window mode into the launched process. */
export function windowModeEnvironment(mode: StardewWindowMode): Readonly<{ GAMEBUDDY_WINDOW_MODE: StardewWindowMode }> {
  return Object.freeze({ GAMEBUDDY_WINDOW_MODE: mode });
}
