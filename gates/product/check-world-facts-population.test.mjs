// red-proof: inject  a duplicated-cause composer -> `world_facts_failure_cause_not_bounded`, `world_facts_failure_tiles_missing`, and `world_facts_counted_success_family_not_bounded`, plus a merging composer -> `world_facts_distinct_causes_merged` (gates/product/check-world-facts-population.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateWorldFactsPopulation } from "./check-world-facts-population.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-world-facts-population.mjs", import.meta.url)));

function bloatedComposer({ events }) {
  const lines = events.map((event) => {
    const action = event.payload.actionId;
    const words = event.payload.state === "succeeded" ? "做成了" : "没做成";
    return `- ${action} ${words}。${"x".repeat(480)}`;
  });
  const addresses = events.map(
    (event) =>
      `${event.payload.actionId} reasonCode=${event.payload.reasonCode}；${events[0]?.payload.evidence?.detail ?? ""}`,
  );
  return `<world-facts>\n${lines.join("\n")}\n可指代的字段：${addresses.join("；")}\n</world-facts>`;
}

function mergingComposer({ events }) {
  const first = events[0];
  return (
    `<world-facts>\n` +
    `- ${first.payload.actionId} ×${String(events.length)}\n` +
    `可指代的字段：${first.payload.actionId} reasonCode=${first.payload.reasonCode}；${first.payload.evidence?.detail ?? ""}\n` +
    `</world-facts>`
  );
}

test("fails red on a composer that repeats one full line per failure receipt and per counted success receipt", () => {
  const report = evaluateWorldFactsPopulation({
    composeFactBrief: bloatedComposer,
    vocabulary: {},
    addressHead: "可指代的字段：",
  });
  const codes = report.findings.map((finding) => finding.code);
  assert.ok(codes.includes("world_facts_failure_cause_not_bounded"));
  assert.ok(codes.includes("world_facts_counted_success_family_not_bounded"));
  const failure = report.findings.find((finding) => finding.code === "world_facts_failure_cause_not_bounded");
  assert.match(failure.detail, /lines=4->16/u, `the duplicated failure lines are measured: ${failure.detail}`);
  const success = report.findings.find((finding) => finding.code === "world_facts_counted_success_family_not_bounded");
  assert.match(success.detail, /lines=4->16/u, `the duplicated success lines are measured: ${success.detail}`);
  assert.ok(report.findings.some((finding) => finding.code === "world_facts_failure_tiles_missing"));
});

test("fails red on a composer that merges distinct refusal codes, blockers or non-tile details", () => {
  const report = evaluateWorldFactsPopulation({
    composeFactBrief: mergingComposer,
    vocabulary: {},
    addressHead: "可指代的字段：",
  });
  const merged = report.findings.find((finding) => finding.code === "world_facts_distinct_causes_merged");
  assert.ok(merged, `distinct causes must not merge: ${JSON.stringify(report.findings)}`);
  assert.match(merged.detail, /statements=1 expected=6/u);
});

test("the real tree passes the world-facts population gate", () => {
  const result = spawnSync(process.execPath, [GATE_PATH], { encoding: "utf8" });
  assert.equal(
    result.status,
    0,
    `the production composer must stay bounded; stdout=${result.stdout} stderr=${result.stderr}`,
  );
  assert.match(result.stdout, /world_facts_population_passed cases=5 fixtures=46 findings=0/u);
});
