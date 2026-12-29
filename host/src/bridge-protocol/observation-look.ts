/**
 * WHICH OBSERVATION, AND WHO ASKED - the kernel's own words.
 *
 * <p>
 * Both are wire vocabulary the Host speaks regardless of which game is attached: `full` is a census and `light` is a body
 * sync, and the asker is one of six billing labels. They lived in `extensions/stardew/bridge/protocol.ts`, which made the pump
 * depend on one game's schema to name its own observation.
 * </p>
 */
/**
 * WHICH observation is being asked for, in one word both ends read.
 *
 * <p>
 * `full` is the census: every `Discover*` family re-read from the live map. `light` is the body sync: the same snapshot
 * frame, its body and clock read live, its row families reused while the last full reading is still valid for this world.
 * The pump's looks ask `light` - every one of them, the opening reading included - because the rows they need are rows
 * somebody else has already bought; the model's own `stardew_observe` and the plan's entry read ask `full` because they
 * are asking "what is in the world". The word is spelled once here so the port, the connection and the wire flag cannot
 * drift apart.
 * </p>
 */
export const OBSERVATION_LOOK = Object.freeze({ full: "full", light: "light" } as const);

/**
 * WHO ASKED, as a closed vocabulary with exactly one authority: this list.
 *
 * <p>
 * MEASURED 2026-12-07 (multiplayer-loop-6fac3d76): one run bought 1,049 observations from a process with six possible
 * callers - the aged pump, the opening pump, the catalog chase, the stale re-take, the model and the launcher - and
 * nothing in the frame could say which. Every attribution after that was a guess, and two of mine were wrong before the
 * day window turned out to be the buyer. The schema carries the same six words and the Mod normalises anything else to
 * `undeclared` rather than refusing the frame, so a billing label can never cost a run its bridge.
 * </p>
 */
export const OBSERVE_ASKERS = Object.freeze([
  "pump_aged",
  "pump_opening",
  "catalog_chase",
  "stale_retake",
  "model",
  "launcher",
] as const);

/** The name one caller uses when it asks. */
export type ObserveAsker = (typeof OBSERVE_ASKERS)[number];

export type ObservationLook = (typeof OBSERVATION_LOOK)[keyof typeof OBSERVATION_LOOK];
