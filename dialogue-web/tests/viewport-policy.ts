/**
 * The viewport population: the real desktop window sizes the suite evaluates.
 *
 * `desktop-tauri/tauri.conf.json` sets one desktop window: 960x640 default, with a
 * 720x520 minimum. The suite is grounded in those dimensions plus the two wide cells
 * the product is used at (1280x720 and 1440x900), rather than a fake phone baseline the
 * desktop shell can never present (`minWidth: 720`, `minHeight: 520`).
 *
 * THE SIZES, AND WHAT MAKES EACH ONE A DIFFERENT LAYOUT. The shell's width folds in
 * `style.css` sit at 860, 768, 640 and 480 px, and the height folds are at the short
 * windows. A cell is here because it sits on a different side of one of them:
 *
 *   - `min-window` 720x520 - the Tauri minimum, below the 860 and 768 folds and the
 *     shortest window the product must work in;
 *   - `default-window` 960x640 - the Tauri default, above the 860 fold and the default
 *     initial height;
 *   - `small-laptop` 1280x720 - the first-screen budget cell and the inherited Playwright
 *     `Desktop Chrome` viewport;
 *   - `desktop` 1440x900 - the widest window, above the 1316 px band.
 *
 * THE CONTRACT EVERY SPEC OWES. A spec that measures the rendered page at two or more
 * viewport sizes is measuring viewport-dependent rendering, and it must evaluate every
 * cell in `VIEWPORT_SIZES` - by iterating that array, so a new cell joins it without an
 * edit - or state a named reason why not, in `VIEWPORT_EXEMPTIONS` of
 * `tools/check-viewport-population.mjs`. A spec that sets one size, or none, owes
 * nothing: it is pinning the layout a defect belongs to, and pinning is a decision.
 * `tools/check-viewport-population.mjs` is the gate over this file.
 *
 * `LAYOUT_PAIR` is the two cells where the two layouts are: the widest desktop window
 * and the minimum desktop window. A journey that varies text, copy or one control
 * across layouts iterates this pair instead of spelling a second list.
 */

export type ViewportSize = Readonly<{
  /** The name a failure message uses, so a red run says "min-window" and not only "720x520". */
  name: string;
  width: number;
  height: number;
  /** What this cell is that the others are not: the fold it sits on, or the window it stands for. */
  reason: string;
}>;

/** The Tauri minimum window: below the 860 and 768 folds, and the shortest supported height. */
export const MIN_WINDOW: ViewportSize = {
  name: "min-window",
  width: 720,
  height: 520,
  reason:
    "The minimum desktop window declared by desktop-tauri/tauri.conf.json (minWidth 720, minHeight 520): below the " +
    "860 and 768 width folds, and the shortest height the shell must remain usable in.",
};

/** The Tauri default window: above the 860 fold, at the default height the product opens at. */
export const DEFAULT_WINDOW: ViewportSize = {
  name: "default-window",
  width: 960,
  height: 640,
  reason:
    "The default desktop window declared by desktop-tauri/tauri.conf.json (960x640): above the 860 fold where the " +
    "unfolded AppBar draws, and the default height a desktop player sees on first launch.",
};

/** The widest declared window: above `min-width: 1316px`, where the shell draws its widest arrangement. */
export const DESKTOP: ViewportSize = {
  name: "desktop",
  width: 1440,
  height: 900,
  reason:
    "The widest window the product is used at, above the `min-width: 1316px` band: the arrangement with the most " +
    "columns, where a surface that is not anchored shows the most empty tail.",
};

/** The first-screen budget: the shortest laptop window the product is held to and the inherited device cell. */
export const SMALL_LAPTOP: ViewportSize = {
  name: "small-laptop",
  width: 1280,
  height: 720,
  reason:
    "The first-screen budget: the shortest laptop window the product is held to, and the cell `first-screen.spec.ts` " +
    "measures Settings against - the connection group must end above 720 px and the voice consent below it. It is " +
    "also the cell Playwright's `Desktop Chrome` device gives, which is why it is the inherited one.",
};

/** Every cell a spec that measures the rendered page at more than one size owes. */
export const VIEWPORT_SIZES: readonly ViewportSize[] = [
  DESKTOP,
  SMALL_LAPTOP,
  DEFAULT_WINDOW,
  MIN_WINDOW,
];

/**
 * The two cells where the two layouts are: the widest desktop window and the minimum desktop window.
 *
 * A journey that varies text, copy or one control across layouts - rather than measuring the layout itself - iterates
 * this pair, so its list is still the declaration's and not a second copy of it.
 */
export const LAYOUT_PAIR: readonly ViewportSize[] = [DESKTOP, MIN_WINDOW];

/**
 * The cell a spec is measured in when it sets no viewport: `playwright.config.ts` installs it.
 *
 * It is the first-screen laptop cell - the one `Desktop Chrome` already gives, so declaring it changes no spec's
 * layout and only turns an undeclared inheritance into a member of the population.
 */
export const DEFAULT_VIEWPORT: ViewportSize = { ...SMALL_LAPTOP };
