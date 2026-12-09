/**
 * `packages/` and `integrations/*\/action-development/` graph rules.
 *
 * The layering these two rulesets express, from generic to game-specific:
 *
 *   packages/                         the neutral shelf. A package may use Node builtins and other packages, and nothing
 *                                     else: it is the one layer both the tooling tree and a game's own action project are
 *                                     allowed to depend on.
 *   integrations/<game>/action-development/
 *                                     a game's contract-generation project. It may read `packages/` and its own tree; it may
 *                                     not reach into `tools/`, `host/` or `dialogue-web/`, because those are the harness and
 *                                     the product, not the contract.
 *
 * Why this file exists: `tools/migrations/stardew-decoupling-red.test.mjs` Case 4 found five reverse edges from
 * `integrations/stardew/action-development/src/` into `tools/` - three fixture helpers, a decompile-root resolver and a
 * PowerShell lifecycle script - and nothing in the repository could see them. They were fixed by moving the shared code onto
 * the neutral shelf; this ruleset is what stops the next one.
 *
 * Run with: `pnpm check:packages-boundaries`.
 */

const GAME_IDENTITY = "stardew|farmhand|smapi";

module.exports = {
  forbidden: [
    {
      name: "packages-must-not-import-the-tooling-tree",
      comment:
        "A package is the bottom of the dependency graph. Reaching into tools/ would make the neutral shelf depend on the harness that drives it.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^tools/" },
    },
    {
      name: "packages-must-not-import-the-product-or-a-game-integration",
      comment:
        "A package may not depend on host/, dialogue-web/ or integrations/: those are the product and the game, and a shared package that needs one of them is not shared.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^(?:host|dialogue-web|integrations)/" },
    },
    {
      name: "packages-must-not-depend-on-each-other-cyclically",
      comment: "The package graph must stay acyclic; a cycle makes ownership of a shared primitive ambiguous.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^packages/", circular: true },
    },
    {
      name: "action-development-must-not-import-the-tooling-tree",
      comment:
        "A game's action project produces contracts. The harness that runs and measures those contracts is the consumer, so the direction is tools/ -> action-development/, never back.",
      severity: "error",
      from: { path: "^integrations/[^/]+/action-development/" },
      to: { path: "^tools/" },
    },
    {
      name: "action-development-must-not-import-the-product",
      comment:
        "A game's action project may not depend on host/ or dialogue-web/: the contract it generates is consumed by them, not the other way round.",
      severity: "error",
      from: { path: "^integrations/[^/]+/action-development/" },
      to: { path: "^(?:host|dialogue-web)/" },
    },
    {
      name: "action-development-must-not-import-another-game",
      comment:
        "One game's action project may not import another game's, which is what a second game would need first.",
      severity: "error",
      from: { path: "^integrations/([^/]+)/action-development/" },
      to: { path: `^integrations/(?!(?:$1)/)[^/]+/` },
    },
    {
      name: "generic-package-must-not-name-a-game",
      comment:
        "Directional signal only: a package whose file name carries no game identity but which names one is a decoupling candidate. Name-derived, so it stays a warning.",
      severity: "warn",
      from: { path: "^packages/", pathNot: `[^/]*(?:${GAME_IDENTITY})[^/]*$` },
      to: { path: `[^/]*(?:${GAME_IDENTITY})[^/]*$` },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
      mainFields: ["module", "main"],
    },
  },
};
