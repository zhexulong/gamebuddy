// red-proof: inject synthetic rows reproducing omitted `*ResultTargets`, non-spatial menus, `colorTargets` in `<world-state>`, `rowDisplayName` dropping `displayName` without `kind`, unbounded `这一带没有`, and `全都要看用 stardew_observe` -> assert exact finding codes (`gates/product/check-observation-signal-value.test.mjs`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { BRIEF_REL, evaluateObservationSignalValue, SCHEMA_REL, VOCAB_REL } from "./check-observation-signal-value.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const GATE_PATH = resolve(fileURLToPath(new URL("./check-observation-signal-value.mjs", import.meta.url)));

function withTreeCopy(mutateFn, fn) {
  const root = mkdtempSync(join(tmpdir(), "obs-signal-value-"));
  try {
    for (const rel of [SCHEMA_REL, VOCAB_REL, BRIEF_REL]) {
      const dst = join(root, rel);
      mkdirSync(join(dst, ".."), { recursive: true });
      cpSync(join(REPO_ROOT, rel), dst);
    }
    mutateFn(root);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("passes on current HEAD after Host signal-value convergence", () => {
  const report = evaluateObservationSignalValue({ root: REPO_ROOT });
  assert.equal(report.blocked, null);
  assert.deepEqual(report.findings, []);
});

test("catches dropping PER_TURN_OMITTED_TARGET_FAMILIES entries and tool hint regression", () => {
  withTreeCopy(
    (root) => {
      const vocabPath = join(root, VOCAB_REL);
      let vocab = readFileSync(vocabPath, "utf8");
      vocab = vocab.replace(/^\s*woodFenceResultTargets:\s*"result_record",\r?\n/mu, "");
      vocab = vocab.replace(/^\s*craftingRecipeTargets:\s*"non_spatial_catalog",\r?\n/mu, "");
      vocab = vocab.replace(/^\s*colorTargets:\s*"redundant_overlay",\r?\n/mu, "");
      vocab = vocab.replace(/^\s*"cropTargets",\r?\n/gmu, "");
      writeFileSync(vocabPath, vocab, "utf8");

      const briefPath = join(root, BRIEF_REL);
      let brief = readFileSync(briefPath, "utf8");
      brief = brief.replace(
        "其余 ${String(rest)} 种未列出",
        "其余 ${String(rest)} 种未列出（全都要看用 stardew_observe，那里的每一行都带槽号）",
      );
      writeFileSync(briefPath, brief, "utf8");
    },
    (root) => {
      const report = evaluateObservationSignalValue({ root });
      const codes = new Set(report.findings.map((f) => `${f.code}:${f.family}`));
      assert.ok(codes.has("result_family_emitted_in_world_state:woodFenceResultTargets"));
      assert.ok(codes.has("non_spatial_family_emitted_in_world_state:craftingRecipeTargets"));
      assert.ok(codes.has("low_signal_overlay_emitted_in_world_state:colorTargets"));
      assert.ok(codes.has("entity_display_name_not_registered:cropTargets"));
      assert.ok(codes.has("world_state_embeds_tool_instruction:formatCarrying"));
    },
  );
});

test("catches rowDisplayName gated solely on kind and unbounded empty summary", () => {
  withTreeCopy(
    (root) => {
      const vocabPath = join(root, VOCAB_REL);
      const vocab = readFileSync(vocabPath, "utf8").replace(
        /function rowDisplayName[\s\S]*?\n\}/u,
        `function rowDisplayName(candidate: Record<string, unknown>): string | undefined {
  return typeof candidate.kind === "string" && typeof candidate.displayName === "string" ? candidate.displayName : undefined;
}`,
      );
      writeFileSync(vocabPath, vocab, "utf8");

      const briefPath = join(root, BRIEF_REL);
      const brief = readFileSync(briefPath, "utf8").replace(
        "    .filter((family) => WORLD_STATE_EMPTY_SUMMARY_FAMILIES.has(family.family))\n",
        "",
      );
      writeFileSync(briefPath, brief, "utf8");
    },
    (root) => {
      const report = evaluateObservationSignalValue({ root });
      const codes = new Set(report.findings.map((f) => f.code));
      assert.ok(codes.has("row_display_name_gated_only_on_kind"));
      assert.ok(codes.has("empty_catalog_enum_unbounded"));
    },
  );
});

test("exits 2 blocked when schema or host sources are absent", () => {
  const empty = mkdtempSync(join(tmpdir(), "obs-signal-empty-"));
  try {
    const res = spawnSync(process.execPath, [GATE_PATH, "--root", empty], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /observation_signal_value_blocked/u);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
