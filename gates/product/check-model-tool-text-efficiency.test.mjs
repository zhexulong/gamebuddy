// red-proof: inject  unbounded catalog array `JSON.stringify(actions)`, repeated row envelope keys (`availableNow`/`snapshotRevision`/`location`), an over-budget tool description, a superseded legacy tool, and raw `planReadingsNote` reading arrays -> asserts `tool_list_output_unbounded`, `tool_json_carries_redundant_row_boilerplate`, `tool_description_exceeds_budget`, `tool_superseded_by_higher_level_tool`, and `plan_readings_note_repeats_per_node` (gates/product/check-model-tool-text-efficiency.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateToolTextEfficiency, MAX_TOOL_DESCRIPTION_CHARS } from "./check-model-tool-text-efficiency.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-model-tool-text-efficiency.mjs", import.meta.url)));

function withSyntheticRoot(files, fn) {
  const root = mkdtempSync(join(tmpdir(), "tool-text-efficiency-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("allows compact, denoised, bounded JSON returns when description stays within budget", () => {
  withSyntheticRoot(
    {
      "host/src/bounded-json-tool.ts": `
        function defineTool<T>(t: T): T { return t; }
        export const boundedCatalog = defineTool({
          name: "stardew_bounded_catalog",
          description: "List matching actions with explicit limit and omitted count.",
          parameters: {},
          execute: async () => {
            const all = [{ actionId: "till_soil" }, { actionId: "water_crop" }];
            const actions = all.slice(0, 20);
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ actions, omitted: all.length - actions.length }) }],
              details: { actions },
            };
          },
        });
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      assert.equal(report.toolsExamined, 1);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("catches unbounded catalog JSON return without slice/omitted as tool_list_output_unbounded", () => {
  withSyntheticRoot(
    {
      "host/src/unbounded-catalog.ts": `
        function defineTool<T>(t: T): T { return t; }
        export const catalogTool = defineTool({
          name: "bad_catalog",
          description: "List all actions.",
          parameters: {},
          execute: async () => {
            const actions = [{ actionId: "a" }, { actionId: "b" }];
            return {
              content: [{ type: "text" as const, text: JSON.stringify(actions) }],
              details: { actions },
            };
          },
        });
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      assert.equal(report.findings.length, 1);
      assert.equal(report.findings[0].code, "tool_list_output_unbounded");
      assert.equal(report.findings[0].tool, "bad_catalog");
    },
  );
});

test("catches repeated envelope metadata inside mapped array elements as tool_json_carries_redundant_row_boilerplate", () => {
  withSyntheticRoot(
    {
      "host/src/boilerplate-catalog.ts": `
        function defineTool<T>(t: T): T { return t; }
        export const catalogTool = defineTool({
          name: "noisy_catalog",
          description: "List actions with duplicated row metadata.",
          parameters: {},
          execute: async () => {
            const raw = [{ id: "till_soil" }];
            const actions = raw.slice(0, 10).map((entry) => ({
              actionId: entry.id,
              availableNow: true,
              snapshotRevision: 42,
              location: "Farm",
            }));
            const payload = { omitted: 0, actions };
            return {
              content: [{ type: "text" as const, text: JSON.stringify(actions) }],
              details: payload,
            };
          },
        });
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      const codes = report.findings.map((f) => f.code);
      assert.ok(codes.includes("tool_json_carries_redundant_row_boilerplate"));
    },
  );
});

test("catches oversized static and builder-derived tool descriptions as tool_description_exceeds_budget", () => {
  const giantDesc = "x".repeat(MAX_TOOL_DESCRIPTION_CHARS + 50);
  withSyntheticRoot(
    {
      "host/src/desc-builder.ts": `
        export function planWorkDescription(actions: unknown[]): string {
          return \`${giantDesc}\` + String(actions.length);
        }
      `,
      "host/src/bloated-desc.ts": `
        import { planWorkDescription } from "./desc-builder.js";
        function defineTool<T>(t: T): T { return t; }
        export const verboseStatic = defineTool({
          name: "verbose_static",
          description: "${giantDesc}",
          parameters: {},
          execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
        });
        export const verboseBuilt = defineTool({
          name: "verbose_built",
          description: planWorkDescription([]),
          parameters: {},
          execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
        });
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      const toolsFlagged = report.findings
        .filter((f) => f.code === "tool_description_exceeds_budget")
        .map((f) => f.tool)
        .sort();
      assert.deepEqual(toolsFlagged, ["verbose_built", "verbose_static"]);
    },
  );
});

test("catches tool whose own description declares it is superseded by another mounted tool", () => {
  withSyntheticRoot(
    {
      "host/src/superseded-tool.ts": `
        function defineTool<T>(t: T): T { return t; }
        export const legacyTool = defineTool({
          name: "stardew_legacy_submit",
          description: "Legacy submit. For loops or batches, use 'stardew_plan_work' instead.",
          parameters: {},
          execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
        });
        export const newTool = defineTool({
          name: "stardew_plan_work",
          description: "Preferred plan builder.",
          parameters: {},
          execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
        });
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      const codes = report.findings.map((f) => `${f.code}:${f.tool}`);
      assert.ok(codes.includes("tool_superseded_by_higher_level_tool:stardew_legacy_submit"));
    },
  );
});

test("catches planReadingsNote emitting raw per-node reading arrays as plan_readings_note_repeats_per_node", () => {
  withSyntheticRoot(
    {
      "host/src/plan-readings.ts": `
        export function planReadingsNote(compiled: any) {
          return {
            boundFromSnapshot: compiled.boundFromSnapshot,
            resolvedFromObservation: compiled.resolvedFromObservation,
            resolvedAtExecution: compiled.resolvedAtExecution,
          };
        }
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      assert.equal(report.planReadingsNotesExamined, 1);
      const findings = report.findings.filter((finding) => finding.code === "plan_readings_note_repeats_per_node");
      assert.equal(findings.length, 3, `every raw reading array is flagged: ${JSON.stringify(report.findings)}`);
      assert.ok(findings.every((finding) => finding.tool === "planReadingsNote"));
      assert.ok(findings.some((finding) => finding.detail === "field=resolvedFromObservation:uncompacted=true"));
    },
  );
});

test("catches planReadingsNote piping raw readings through a non-grouping helper", () => {
  withSyntheticRoot(
    {
      "host/src/plan-readings.ts": `
        function identity(lines: readonly string[]): readonly string[] { return lines; }
        export function planReadingsNote(compiled: any) {
          return { resolvedFromObservation: identity(compiled.resolvedFromObservation) };
        }
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      assert.ok(
        report.findings.some(
          (finding) =>
            finding.code === "plan_readings_note_repeats_per_node" &&
            finding.detail === "field=resolvedFromObservation:callee=identity",
        ),
      );
    },
  );
});

test("allows planReadingsNote when all three reading arrays are grouped by a Map-keyed compaction helper", () => {
  withSyntheticRoot(
    {
      "host/src/plan-readings.ts": `
        function compactPlanReadings(lines: readonly string[]): readonly string[] {
          const groups = new Map<string, string[]>();
          for (const line of lines) {
            const family = line.includes("family=") ? "family" : "";
            const kind = line.includes("kind=") ? "kind" : "";
            const key = family + kind;
            groups.set(key, [...(groups.get(key) ?? []), line]);
          }
          return [...groups.values()].map((group) => group.join(" "));
        }
        export function planReadingsNote(compiled: any) {
          return {
            boundFromSnapshot: compactPlanReadings(compiled.boundFromSnapshot),
            resolvedFromObservation: compactPlanReadings(compiled.resolvedFromObservation),
            resolvedAtExecution: compactPlanReadings(compiled.resolvedAtExecution),
          };
        }
      `,
    },
    (root) => {
      const report = evaluateToolTextEfficiency({ root });
      assert.equal(report.planReadingsNotesExamined, 1);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("exits 2 blocked when root contains no defineTool definitions", () => {
  withSyntheticRoot(
    {
      "host/src/empty.ts": `export const x = 1;`,
    },
    (root) => {
      const res = spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
      assert.equal(res.status, 2);
      assert.match(res.stdout, /tool_text_efficiency_blocked/u);
    },
  );
});

/**
 * The falsifiers above prove the RULES; this proves the TREE.
 *
 * Every case before this one builds a synthetic root, so the whole suite could stay green while the real
 * `host/src` grew a 4000-character description or dropped the `.slice` that bounds a catalog return: the gate
 * would never have read the code it exists to judge. This is the reading that makes the gate's registration
 * honest - `gates/meta/prelive-register-tables.mjs` files it as `elsewhere` because this suite runs on every
 * push, and this assertion is what that reason means.
 */
test("the repository itself is clean: every mounted tool's text is inside the budget", () => {
  const report = evaluateToolTextEfficiency();
  // Fail on zero: an empty population agrees with every assertion below.
  assert.ok(
    report.toolsExamined > 0 && report.filesExamined > 0,
    `blocked: examined ${String(report.filesExamined)} files and ${String(report.toolsExamined)} tools, which is not a population`,
  );
  assert.deepEqual(
    report.findings.map((finding) => `${finding.code}:${String(finding.tool ?? finding.file)}`),
    [],
    `the mounted tools on this tree break the text budget the model pays for on every turn`,
  );
});
