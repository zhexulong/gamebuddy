// red-proof: inject  overlapping clauses between `alwaysOnPremise` and `constant: true` entry, and between `card.system_prompt` and `amber-game.main` -> asserts `always_on_premise_duplicates_constant_entry` and `input_claim_stated_twice` (gates/product/check-prompt-input-duplication.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluatePromptInputDuplication, PRESET_PATHS } from "./check-prompt-input-duplication.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-prompt-input-duplication.mjs", import.meta.url)));

function withSyntheticPresets(files, fn) {
  const root = mkdtempSync(join(tmpdir(), "prompt-duplication-"));
  try {
    for (const [rel, data] of Object.entries(files)) {
      const full = join(root, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, JSON.stringify(data, null, 2), "utf8");
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("passes when worldbook alwaysOnPremise, constant entries, and co-mounted writers are disjoint", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: {
        data: { system_prompt: "永远以发小的第一人称自然接话，不走结构化清单报告。" },
      },
      [PRESET_PATHS.gamePreset]: {
        prompts: [
          { identifier: "main", enabled: true, content: "站在老农场里按当前工具与地形实际推进农务工作。" },
          { identifier: "jailbreak", enabled: true, content: "有未结束动作时不凑闲话，等落定后再回应。" },
        ],
      },
      [PRESET_PATHS.gameWorldbook]: {
        alwaysOnPremise: "凌晨两点未在室内上床会在野外昏厥并扣急救医药费。",
        entries: [
          {
            entryId: "wb-game-01",
            constant: true,
            content: "杂草、碎石和树枝需要各自对应的镰刀、十字镐和斧头来清理。",
          },
        ],
      },
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("catches alwaysOnPremise repeating a constant:true worldbook entry as always_on_premise_duplicates_constant_entry", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.gameWorldbook]: {
        alwaysOnPremise: "农舍门口与屋外墙边适合摆放木箱分类收纳杂物。",
        entries: [
          {
            entryId: "wb-game-01",
            constant: true,
            content: "农舍门口与屋外墙边适合摆放木箱分类收纳木料、石头与富余种子。",
          },
        ],
      },
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.equal(report.findings.length, 1);
      assert.equal(report.findings[0].code, "always_on_premise_duplicates_constant_entry");
      assert.equal(report.findings[0].entryId, "wb-game-01");
    },
  );
});

test("catches co-mounted Game preset and card restating the same rule as input_claim_stated_twice", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: {
        data: { system_prompt: "同段过场刚交代过还在等时，安静等放行，别连着刷话。" },
      },
      [PRESET_PATHS.gamePreset]: {
        prompts: [
          {
            identifier: "main",
            enabled: true,
            content: "同段过场刚交代过还在等时，安静等放行就好，别连着刷话车轱辘重复。",
          },
        ],
      },
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.equal(report.findings.length, 1);
      assert.equal(report.findings[0].code, "input_claim_stated_twice");
      assert.equal(report.findings[0].surface, "game");
    },
  );
});

test("exits 2 blocked when preset inputs are missing", () => {
  const root = mkdtempSync(join(tmpdir(), "prompt-duplication-missing-"));
  try {
    const res = spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /prompt_input_duplication_blocked/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
