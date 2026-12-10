import { installActionPolicyCatalogue } from "../../action-policy/action-policy.js";
import { STARDEW_ACTION_POLICY_CATALOGUE } from "../../games/stardew/tools/action-registry.js";

/**
 * THE ONE STATEMENT THAT FILLS THE KERNEL'S ACTION-POLICY SLOT.
 *
 * <p>
 * The kernel owns the QUESTIONS - which actions this build can mount, which of them are expression rather than work,
 * whether a plan-builder surface keeps a flat tool for one (`host/src/action-policy/`) - and the game owns the ANSWERS
 * (`STARDEW_ACTION_POLICY_CATALOGUE`). Only this layer, `composition/`, is allowed to know both sides (ADR-0007,
 * `generic-non-composition-must-not-import-games`), so the binding is written here once and every composition entry
 * states it with one call rather than importing the game's catalogue itself.
 * </p>
 *
 * <p>
 * WHY EACH ENTRY STATES IT. `main.ts`, `composition/stardew/farmhand-companion-preview.ts` and
 * `composition/desktop-host-composition.ts` each reach the kernel's questions without loading any of the others, and
 * `actionPolicyCatalogue()` throws `action_policy_catalogue_not_installed` rather than answering with an empty
 * catalogue - an absent game is not an empty one. A transitive fill (a game module registering itself at import time,
 * or one entry inheriting another's import) would make the answer depend on which modules happened to load first.
 * </p>
 */
export function installStardewActionPolicyCatalogue(): void {
  installActionPolicyCatalogue(STARDEW_ACTION_POLICY_CATALOGUE);
}
