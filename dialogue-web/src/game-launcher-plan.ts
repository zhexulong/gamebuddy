// source-invariant: `InSystemAction` in `game-lifecycle-controls.ts` is the closed union this file's step type is derived
// from; `GameSessionControls.forwardActions` is the only list of steps a phase offers.
// source-expiry: when `forwardActions` stops being the phase's single declaration of its own steps.
import type { GameSessionControls, InSystemAction } from "./game-lifecycle-controls.js";
import { assertNever } from "./assert-never.js";

/**
 * The three presses that take a player from "the game is installed" to "she is in the world".
 *
 * DERIVED FROM THE PHASE, not listed here: they are the members of `InSystemAction` this surface's
 * `forwardActions` already names, and the sequence below is the order in which those declarations
 * appear. A step the state does not offer is never in it, so the launcher cannot promise a press the
 * panel withholds.
 */
export type GameLauncherStep = Extract<InSystemAction, "activate" | "setup" | "launch">;

export type GameLauncherPlan = Readonly<{
  /**
   * The catalogue key the one primary control's text comes from - never a sentence of its own.
   *
   * The panel renders `labels[labelKey]`, so this module holds no user-facing prose: the same reason `no-raw-user-text-gate`
   * exists, and the reason a queued press cannot be shipped in one language only.
   */
  labelKey: GameLauncherLabelKey;
  /** The presses one click dispatches, in order, stopping at the first one that fails. */
  steps: readonly GameLauncherStep[];
  /**
   * The single step the player must take before the sequence can run at all, or null when there is
   * none. Never a list: the defect this replaces was a panel that offered every unfinished step at
   * once and left the player to work out which one was blocking.
   */
  blockedBy: Readonly<{ step: GameLauncherStep }> | null;
}>;

/** The catalogue keys one press can take its text from. */
export type GameLauncherLabelKey = "gameActivation" | "gameSetup" | "gameLaunch" | "gameLaunchAll";

/** The members of `InSystemAction` the launcher runs, in the order they are pressed. */
const LAUNCHER_SEQUENCE: readonly GameLauncherStep[] = Object.freeze(["activate", "setup", "launch"]);

function isLauncherStep(action: GameSessionControls["forwardActions"][number]): action is GameLauncherStep {
  return (LAUNCHER_SEQUENCE as readonly string[]).includes(action);
}

/**
 * One press, all the way in.
 *
 * MEASURED (`design/tasks/active/stardew-onboarding-and-turn-latency.md` §一 根因 A): getting in took
 * three separate presses - enable the companion, initialise the configuration, start the game - with
 * the internal lifecycle words exposed at each stop, and a player who stopped half way held an activated
 * attempt with nothing on screen that said what was left.
 *
 * WHAT THIS DOES NOT DO: it does not invent a step the state does not offer, and it does not reorder.
 * `steps` is exactly the launcher actions this phase's own `forwardActions` names, in the declared
 * sequence; a phase that offers none (launching, running, restart-required) has no press at all.
 */
export function deriveLauncherPlan(controls: GameSessionControls): GameLauncherPlan {
  // THE ONE BLOCKING FACT THIS SURFACE ALREADY KNOWS ABOUT, said as the step it blocks. `installationRequired`
  // is the panel's own flag for "the game folder is not registered", and registration is what `activate`
  // waits on, so the press that cannot run is `activate` and nothing else.
  if (controls.installationRequired)
    return Object.freeze({
      labelKey: "gameLaunchAll" as const,
      steps: Object.freeze([]),
      // THE SENTENCE THAT EXPLAINS IT IS THE PANEL'S OWN (`labels.gameInstallationRequired`, already drawn under this step
      // for exactly this fact). Naming the blocked step is this module's whole answer.
      blockedBy: Object.freeze({ step: "activate" as const }),
    });

  const steps = controls.forwardActions.filter(isLauncherStep);
  if (steps.length === 0)
    return Object.freeze({ labelKey: "gameLaunchAll" as const, steps: Object.freeze([]), blockedBy: null });

  return Object.freeze({
    // ONE PRESS NAMES THE WHOLE WAY IN; a single remaining press names itself.
    labelKey: steps.length === 1 ? labelKeyOf(steps[0]!) : ("gameLaunchAll" as const),
    steps: Object.freeze(steps),
    blockedBy: null,
  });
}

function labelKeyOf(step: GameLauncherStep): GameLauncherLabelKey {
  switch (step) {
    case "activate":
      return "gameActivation";
    case "setup":
      return "gameSetup";
    case "launch":
      return "gameLaunch";
    default:
      // A new launcher step must not compile until it names the catalogue key it presses.
      return assertNever(step);
  }
}

/**
 * One press, dispatched step by step, stopping at the first press that fails.
 *
 * THE SHELL OWNS THE CALLS (`handlers.activate`/`setup`/`launch` each return void and their outcome arrives as a
 * projection), so this takes the calls as an argument and answers what happened:
 *
 * - `pressed` is the steps that really ran, in the order they ran;
 * - `failed` is the first step that answered no, with its reason, and NOTHING after it runs.
 *
 * A THROW IS A FAILURE AND IT IS NAMED. A press that rejects is the one case where continuing would be worst - the
 * player would be told the sequence ran - so the error's message becomes the reason instead of being swallowed by a
 * `catch {}` that reads as success.
 */
export async function runLauncherSequence(
  steps: readonly GameLauncherStep[],
  press: (step: GameLauncherStep) => Promise<Readonly<{ ok: boolean; reason?: string }>>,
): Promise<
  Readonly<{
    pressed: readonly GameLauncherStep[];
    failed: Readonly<{ step: GameLauncherStep; reason: string }> | null;
  }>
> {
  const pressed: GameLauncherStep[] = [];
  for (const step of steps) {
    let outcome: Readonly<{ ok: boolean; reason?: string }>;
    try {
      outcome = await press(step);
    } catch (error) {
      return Object.freeze({
        pressed: Object.freeze([...pressed]),
        failed: Object.freeze({ step, reason: error instanceof Error ? error.message : String(error) }),
      });
    }
    if (!outcome.ok)
      return Object.freeze({
        pressed: Object.freeze([...pressed]),
        failed: Object.freeze({ step, reason: outcome.reason ?? "unspecified" }),
      });
    pressed.push(step);
  }
  return Object.freeze({ pressed: Object.freeze([...pressed]), failed: null });
}
