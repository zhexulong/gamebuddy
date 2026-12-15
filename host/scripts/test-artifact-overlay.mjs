import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Test-artifact-only overlay. The production source has no test-support edge;
 * after TypeScript emits it, this injects observation into the test copy alone.
 * It observes an already-materialized runtime and cannot construct or mint any
 * production binding/capability.
 */
export function applyGameRuntimeMaterializerTestOverlay(stagingRoot) {
  const relativeModule =
    "composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js";
  const target = resolve(stagingRoot, relativeModule);
  const source = readFileSync(target, "utf8");
  const importMarker = 'import { materializeExactEnter, } from "./continuity-semantic-game-runtime-materializer.internal.js";';
  const runtimeMarker = "                const runtime = constructed.runtime;";
  const materializeMarker = "            return await materializeExactEnter(reservation, permit, async (execution, admission) => {";
  const closeMarker = "            });\n        },\n    });\n}";
  if (
    !source.includes(importMarker) ||
    !source.includes(runtimeMarker) ||
    !source.includes(materializeMarker) ||
    !source.includes(closeMarker)
  )
    throw new Error("test_materializer_overlay_source_shape_changed");
  const overlaid = source
    .replace(
      importMarker,
      `${importMarker}\nimport { forgetMaterializedProductionRuntimeForTest, recordMaterializedProductionRuntimeForTest, } from "./continuity-semantic-game-runtime-materializer.test-support.js";`,
    )
    .replace(
      materializeMarker,
      "            let observedRuntime;\n            const materialized = await materializeExactEnter(reservation, permit, async (execution, admission) => {",
    )
    .replace(
      "                let ingressActivated = false;",
      "                observedRuntime = runtime;\n                let ingressActivated = false;",
    )
    .replace(
      closeMarker,
      `            });\n            if (observedRuntime === undefined) return materialized;\n            let observed;\n            observed = Object.freeze({\n                ...materialized,\n                close: async () => {\n                    try { await materialized.close(); }\n                    finally { forgetMaterializedProductionRuntimeForTest(observed); }\n                },\n                teardownClose: async (closePermit) => {\n                    try { return await materialized.teardownClose(closePermit); }\n                    finally { forgetMaterializedProductionRuntimeForTest(observed); }\n                },\n            });\n            recordMaterializedProductionRuntimeForTest(observed, observedRuntime);\n            return observed;\n        },\n    });\n}`,
    );
  writeFileSync(target, overlaid);
}
