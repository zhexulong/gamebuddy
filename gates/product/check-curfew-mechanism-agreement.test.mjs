/**
 * Falsifiers for `check-curfew-mechanism-agreement.mjs`, each on a real directory tree.
 *
 * The gate reads two authorities - the engine's own pass-out line and the shipped presets - so a fixture is a presets
 * directory plus a decompiled `Game1.cs` fragment. Nothing is mocked: the same `judgeCurfewAgreement` the command runs
 * is driven over the tree, and the assertions are the codes it reports.
 *
 * red-proof: inject  a pass-out hour that disagrees (03:00 while the engine says 2600) ->
 *                    `pass_out_hour_disagrees_with_the_engine`
 * red-proof: inject  a stopping hour after the deadline (01:45 with 收手) -> `stop_work_after_the_deadline`
 * red-proof: inject  a bed time after the engine's curfew (03:00 上床) -> `bed_time_after_the_curfew`
 * red-proof: inject  a clause carrying BOTH her red line and the engine's pass-out ->
 *                    two claims, each classified by its OWN span (the false positive this gate shipped with)
 * red-proof: inject  an engine source with no `timeOfDay >= NNNN` line -> `status=blocked engine_curfew_declaration_not_found`
 * red-proof: inject  a presets tree that names no clock -> the `allowEmpty:` line, exit 0 (a genuine zero, named)
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  CURFEW_CHECKS,
  ENGINE_SOURCE,
  claimsOf,
  clockTokens,
  engineCurfewMinutes,
  judgeCurfewAgreement,
  renderReport,
} from "./check-curfew-mechanism-agreement.mjs";

const roots = [];

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const ENGINE_FRAGMENT =
  "    /// <summary>The engine's own pass-out threshold (`Farmer.cs:3408`).</summary>\n    public const int PassOutThreshold = 2600;\n";

/** A root with the engine fragment and one preset document per entry of `presets`. */
function fixture(presets, { engine = ENGINE_FRAGMENT } = {}) {
  const root = mkdtempSync(join(tmpdir(), "curfew-mechanism-"));
  roots.push(root);
  mkdirSync(join(root, "assets", "tavern", "presets"), { recursive: true });
  for (const [name, document] of Object.entries(presets))
    writeFileSync(join(root, "assets", "tavern", "presets", name), `${JSON.stringify(document, null, 2)}\n`);
  if (engine !== null) {
    const path = join(root, ENGINE_SOURCE);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, engine);
  }
  return root;
}

const book = (content) => ({ entries: [{ title: "深夜作息", content }] });

test("the curfew is this product's own declaration of the engine's pass-out hour", () => {
  assert.equal(engineCurfewMinutes(ENGINE_FRAGMENT), 26 * 60);
  assert.equal(engineCurfewMinutes("public const int PassOutThreshold = 2500;\n"), 25 * 60);
  assert.equal(engineCurfewMinutes("nothing like the declaration here"), null);
});

test("a clock is read as the night hour it means, including the minutes spoken without 「分」", () => {
  assert.deepEqual(
    clockTokens("一到一点二十便收手").map((token) => token.minutes),
    [25 * 60 + 20],
  );
  assert.deepEqual(
    clockTokens("凌晨02:00强制就寝").map((token) => token.minutes),
    [26 * 60],
  );
  assert.deepEqual(
    clockTokens("一点半前上床").map((token) => token.minutes),
    [25 * 60 + 30],
  );
});

test("a pass-out hour that disagrees with the engine fails, and the finding names the field", () => {
  const root = fixture({ "book.json": book("凌晨03:00还没进屋就会晕在野外。") });
  const report = judgeCurfewAgreement({ root });
  assert.equal(report.code, "failed");
  assert.deepEqual(
    report.findings.map((finding) => `${finding.code}:${finding.field}`),
    ["pass_out_hour_disagrees_with_the_engine:entries[0].content"],
  );
});

test("a stopping hour after the product's deadline fails, while an earlier one is a habit and passes", () => {
  const late = judgeCurfewAgreement({ root: fixture({ "book.json": book("一到01:45就得收手回屋。") }) });
  assert.equal(late.code, "failed");
  assert.equal(late.findings[0].code, "stop_work_after_the_deadline");

  const early = judgeCurfewAgreement({ root: fixture({ "book.json": book("一到一点二十便会立刻收手回屋。") }) });
  assert.equal(early.code, "passed", JSON.stringify(early.findings));
});

test("a bed time after the engine's curfew fails, while the deadline itself passes", () => {
  const late = judgeCurfewAgreement({ root: fixture({ "book.json": book("三点才上床。") }) });
  assert.equal(late.code, "failed");
  assert.equal(late.findings[0].code, "bed_time_after_the_curfew");

  const atTheDeadline = judgeCurfewAgreement({
    root: fixture({ "book.json": book("未能在02:00前进入农舍上床就会晕在野外。") }),
  });
  assert.equal(atTheDeadline.code, "passed", JSON.stringify(atTheDeadline.findings));
});

test("two clocks in one clause are judged by their own spans, not by the clause's whole vocabulary", () => {
  // Measured while writing this gate: 「守死一点半红线：昔日算账算上头在凌晨两点晕在野外」 was read as two curfew claims,
  // and her own 01:30 red line was then reported as disagreeing with the engine's 02:00. The spans are the unit.
  const document = { entries: [{ content: "守死一点半红线：昔日算账算上头在凌晨两点晕在野外。" }] };
  const claims = claimsOf(document);
  assert.deepEqual(
    claims.map((claim) => `${claim.kind}:${String(claim.minutes)}`),
    ["stop_work:1530", "pass_out:1560"],
  );
  const report = judgeCurfewAgreement({ root: fixture({ "book.json": document }) });
  assert.equal(report.code, "passed", JSON.stringify(report.findings));
});

test("a presets tree that names no clock is a genuine zero, and it says so", () => {
  const report = judgeCurfewAgreement({ root: fixture({ "book.json": book("喜欢在雨天钓鱼。") }) });
  assert.equal(report.code, "passed");
  assert.equal(report.claims, 0);
  const lines = renderReport(report);
  assert.match(lines[0], /examined 1 file\(s\) · 0 claim\(s\)/u);
  assert.match(lines.join("\n"), /allowEmpty: no preset states a curfew or a stopping hour/u);
});

test("an engine source the gate cannot read is blocked, never green", () => {
  const absent = judgeCurfewAgreement({ root: fixture({ "book.json": book("凌晨02:00就寝。") }, { engine: null }) });
  assert.equal(absent.code, "engine_source_unreadable");
  assert.match(renderReport(absent).join("\n"), /status=blocked engine_source_unreadable/u);

  const withoutTheLine = judgeCurfewAgreement({
    root: fixture({ "book.json": book("凌晨02:00就寝。") }, { engine: "// the pass-out moved somewhere else\n" }),
  });
  assert.equal(withoutTheLine.code, "engine_curfew_declaration_not_found");
  assert.match(renderReport(withoutTheLine).join("\n"), /status=blocked engine_curfew_declaration_not_found/u);
});

test("the gate prints a self-verification report the meta gates can read, one check per rule", () => {
  // `check-harness-conformance` reads `{gate, checks[]}` to tell a gate that asserted something from one that only
  // printed a table. Emitting it here is what keeps this gate out of `GATES_WITHOUT_FALSIFIER`, so the report is part of
  // the contract rather than a nicety: a red run must name which rule produced it.
  const report = judgeCurfewAgreement({ root: fixture({ "book.json": book("一到01:45就得收手回屋。") }) });
  const printed = renderReport(report);
  const self = JSON.parse(printed.at(-1));
  assert.equal(self.gate, "check-curfew-mechanism-agreement");
  assert.deepEqual(
    self.checks.map((check) => `${check.id}:${check.status}`),
    [
      "pass_out_hour_disagrees_with_the_engine:passed",
      "stop_work_after_the_deadline:failed",
      "bed_time_after_the_curfew:passed",
    ],
    "the failing rule is named by its own id, and the two that passed say so",
  );
  assert.equal(self.claims, report.claims);
  assert.equal(self.status, "failed");

  // A blocked run states `blocked` on every rule rather than inventing verdicts for rules it never reached, and it still
  // prints the report: a reader that runs the gate once to ask "can this fail" must not get silence.
  const blockedLines = renderReport(judgeCurfewAgreement({ root: fixture({}, { engine: null }) }));
  assert.match(blockedLines[0], /^status=blocked engine_source_unreadable/u);
  const blockedSelf = JSON.parse(blockedLines.at(-1));
  assert.equal(blockedSelf.status, "blocked");
  assert.deepEqual(
    blockedSelf.checks.map((check) => `${check.id}:${check.status}`),
    CURFEW_CHECKS.map((id) => `${id}:blocked`),
  );
});
