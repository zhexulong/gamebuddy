const path = require("node:path");

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-host-production-circular-dependencies",
      comment: "Host production roots must not form an import cycle.",
      severity: "error",
      from: {
        path: "^host/src/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        circular: true,
        path: "^host/src/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
    },
    {
      name: "generic-layers-must-not-import-games",
      comment: "ADR-0007: bootstrap and containment must not depend on specific game implementations. Composition is EXCLUDED because the same ADR allows it the composition root to bind one selected game adapter (composition -> runtime/core + one selected game adapter + private platform modules).",
      severity: "error",
      from: {
        path: "^host/src/(?:bootstrap|containment)/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/extensions/",
      },
    },
    {
      name: "generic-non-composition-must-not-import-games",
      comment:
        "Core host/src/ may not statically import any optional game extension under extensions/; only the extension tree itself and test sources may. Composition reaches an optional extension through the neutral extension-host binding instead.",
      severity: "error",
      from: {
        path: "^host/src/",
        pathNot:
          "^host/src/extensions/|(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/extensions/",
      },
    },
    {
      name: "core-kernel-must-not-import-stardew-extension",
      comment:
        "Core top-level kernel modules (everything directly under host/src except the composition entry main.ts) must not depend on the Stardew extension under extensions/stardew.",
      severity: "error",
      from: {
        path: "^host/src/(?!main\\.ts$)[^/]+\\.ts$",
        pathNot: "\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/extensions/",
      },
    },
    {
      name: "game-browser-must-not-import-stardew",
      comment:
        "The game-browser projection layer is game-agnostic: it may not import the Stardew game or composition extension, regardless of which generic directory rule already covers games/*.",
      severity: "error",
      from: {
        path: "^host/src/game-browser/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/extensions/",
      },
    },
    {
      name: "games-must-not-import-other-games",
      comment:
        "Optional extensions may not import another extension. The neutral shared shelf is packages/, not a sibling extension.",
      severity: "error",
      from: {
        path: "^host/src/extensions/([^/]+)/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/extensions/(?!$1/)",
      },
    },
    {
      name: "games-must-not-import-unapproved-generic-layers",
      comment:
        "An extension may consume approved generic boundary contracts, but must not reach bootstrap or containment infrastructure.",
      severity: "error",
      from: {
        path: "^host/src/extensions/[^/]+/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$",
      },
      to: {
        path: "^host/src/(?:bootstrap|containment)/",
      },
    },
    {
      name: "no-test-fixtures-in-production",
      comment: "Production modules must never import test fixtures or test support: the fixture tree is compiled into the production artifact only if some production root reaches it.",
      severity: "error",
      from: {
        path: "^host/src/",
        pathNot: "(?:^|/)(?:test-fixtures|test-support)(?:/|$)|\\.test\\.(?:ts|tsx)$|\\.test-fixtures\\.ts$|fixture-worker\\.ts$",
      },
      to: {
        path: "^host/src/(?:test-fixtures|test-support)/",
        pathNot: "\\.test\\.(?:ts|tsx)$",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    includeOnly: "^host/src/",
    tsConfig: {
      fileName: path.join(__dirname, "host", "tsconfig.production.json"),
    },
    // This graph cannot see type-only edges, and every rule below is blind to them.
    //
    // With this off, each TypeScript module is transpiled to JavaScript and the result
    // is parsed, so `import type` edges are erased before the graph exists. The rule
    // that matters here is `games-must-not-import-unapproved-generic-layers`: a
    // `games/**` type-only import of a generic layer is not in this graph at all and the
    // rule reports passed over it. That is how the edge fixed in 1634c8cc survived until
    // the seam checker caught it.
    //
    // The authority for type-only edges is gates/product/check-host-game-physical-seam.mjs,
    // which reads source text (`import type`, `import("path").Type`, `require`,
    // import-equals). Its scope is the architecture question and nothing else: it judges
    // WHICH LAYER may reach which (games -> bootstrap/containment/composition, the
    // containment runtime's own vocabulary, the registration facade, raw desktop/native
    // modules), including the spellings this graph erases, and it fails closed on a computed
    // `import()` or `require()` it cannot resolve; but it builds no graph, so it cannot see a
    // cycle between any two modules that are not directly importing each other, and it judges
    // import paths rather than resolution, so a barrel, an alias or a bare specifier it does
    // not name is outside it -- those two gaps are this file's, by construction.
    //
    // Enabling it IS the eventual fix, and not a free switch. Measured 2026-11-25 with
    //   pnpm exec depcruise --config .dependency-cruiser.host-production.cjs \
    //     host/src/main.ts host/src/extensions/stardew/stardew-attachment.ts \
    //     host/src/extensions/stardew/farmhand-companion-preview.ts \
    //     host/src/composition/desktop-host-composition.ts --output-type json
    // and with the same command against a copy of this file whose only change is this
    // option flipped, on the same worktree minutes apart - so the delta is the durable
    // reading, not the absolute count: 261 modules / 683 edges / 2 circular violations
    // become 272 modules (+11) / 1082 edges (+58%) / 31 circular violations (+29). Every
    // one of the 29 added cycles closes through at least one type-only edge and therefore
    // never happens at run time. Restricting that rule to non-type-only edges still leaves
    // 24, because depcruise reports the run-time edge of a mixed cycle. So the blocker is
    // the type-only cycles that need adjudication -- either the cycles are removed or the
    // circular rule is rewritten to judge the run-time graph -- and never a baseline entry.
    // Until that is done this option stays off and the seam checker above owns the edges it
    // cannot see; gates/product/check-host-game-physical-seam.test.mjs fails when this
    // option changes without that reconciliation.
    tsPreCompilationDeps: false,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
      mainFields: ["module", "main"],
    },
  },
};
