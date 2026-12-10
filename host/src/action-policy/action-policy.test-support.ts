import { installStardewActionPolicyCatalogue } from "../composition/stardew/stardew-action-policy-install.js";

/**
 * THE COMPOSITION A COMPILED TEST CHILD DOES NOT PERFORM, and the one statement it has to make on the kernel's behalf.
 *
 * <p>
 * Production fills the kernel's action-policy slot in the composition root (`composition/desktop-host-composition.ts`,
 * `main.ts`, `composition/stardew/farmhand-companion-preview.ts`), which is the one layer allowed to know both sides.
 * A compiled test imports the module it measures instead, so 204 of 553 test files reach a kernel question - the
 * expression turn gate, the knowledge tools, the companion habits projection - without ever loading a composition root,
 * and every one that CALLS a seam throws `action_policy_catalogue_not_installed`.
 * </p>
 *
 * <p>
 * The fix is stated once here and applied once by the preload every compiled test child runs
 * (`host/scripts/compiled-test-bootstrap.mjs`), rather than by an install line in two hundred test files or by a game
 * that registers itself at import time - an import-time registration would make the kernel's answer depend on which
 * modules happened to load first.
 * </p>
 *
 * <p>
 * It is TEST-ONLY: it lives outside the production typecheck and the production artifact, and no production module may
 * import it (`no-test-fixtures-in-production`).
 * </p>
 */
export function installStardewActionPolicyCatalogueForTest(): void {
  installStardewActionPolicyCatalogue();
}
