/**
 * The lifecycles a plan node may name: the same two the Mod's own Body Program catalog projects
 * (`integrations/stardew/src/Core/BodyPrograms/FarmhandBodyProgramCatalogProjection.cs:TryProject`: `live_verified`
 * "is an admission, not a draft" - the action really ran on the target game version and produced a native receipt).
 *
 * <p>
 * WHY IT IS THE HOST'S AND NOT THE PLAN COMPILER'S. Two layers ask this question about an authenticated registration -
 * the generic integration catalog decides which actions a surface OFFERS (`game-integration-adapter.ts`) and the game's
 * plan compiler decides which of those a plan may CARRY (`extensions/stardew/tools/body-program-script.ts`). They must give
 * the same answer: measured, a catalog narrower than the compiler refused plans one layer above had already approved,
 * which cost a full reasoning round per refused plan. One declaration, read by both, is the only shape in which they
 * cannot drift.
 * </p>
 */
export const PLAN_ACTION_LIFECYCLES: readonly string[] = Object.freeze(["published", "live_verified"]);
