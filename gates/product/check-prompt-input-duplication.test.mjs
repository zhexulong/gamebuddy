// red-proof: inject  overlapping clauses between a worldbook's `alwaysOnPremise` and a `constant: true` entry, and between a card field and the surface preset's `main` -> asserts `always_on_premise_duplicates_constant_entry` and `input_claim_stated_twice`; two presets declaring one surface -> blocked with `preset_surface_ambiguous` (gates/product/check-prompt-input-duplication.test.mjs)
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

/** One assembly preset, declaring the surface its own `name`/`description` names. */
function preset(main, { name = "测试预设 (Game Surface)", jailbreak = "" } = {}) {
  return {
    name,
    prompts: [
      { identifier: "main", enabled: true, content: main },
      ...(jailbreak === "" ? [] : [{ identifier: "jailbreak", enabled: true, content: jailbreak }]),
    ],
  };
}

const GAME_PRESET = `${PRESET_PATHS.presetsDirectory}/surface-game.json`;
const CHAT_PRESET = `${PRESET_PATHS.presetsDirectory}/surface-chat.json`;

test("passes when the card, the book and the surface preset are disjoint", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: {
        data: { system_prompt: "永远以发小的第一人称自然接话，不走结构化清单报告。" },
      },
      [PRESET_PATHS.worldbook]: {
        alwaysOnPremise: "凌晨两点未在室内上床会在野外昏厥并扣急救医药费。",
        entries: [
          {
            entryId: "wb-01",
            constant: true,
            content: "杂草、碎石和树枝需要各自对应的镰刀、十字镐和斧头来清理。",
          },
        ],
      },
      [GAME_PRESET]: preset("站在老农场里按当前工具与地形实际推进农务工作。"),
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
      assert.equal(report.presetsDeclared, 1);
      assert.equal(report.presetsUndeclared, 0);
    },
  );
});

test("catches alwaysOnPremise repeating a constant:true entry as always_on_premise_duplicates_constant_entry", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.worldbook]: {
        alwaysOnPremise: "农舍门口与屋外墙边适合摆放木箱分类收纳杂物。",
        entries: [
          {
            entryId: "wb-01",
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
      assert.equal(report.findings[0].entryId, "wb-01");
    },
  );
});

test("catches the card and the surface preset restating one rule as input_claim_stated_twice", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: {
        data: { system_prompt: "同段过场刚交代过还在等时，安静等放行，别连着刷话。" },
      },
      [GAME_PRESET]: preset("同段过场刚交代过还在等时，安静等放行就好，别连着刷话车轱辘重复。"),
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.equal(report.findings.length, 1);
      assert.equal(report.findings[0].code, "input_claim_stated_twice");
      assert.equal(report.findings[0].surface, "Game Surface");
      assert.equal(report.findings[0].writerA, "card.system_prompt");
      assert.equal(report.findings[0].writerB, GAME_PRESET);
    },
  );
});

test("the preset a surface mounts comes from its own declaration, not its file name", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: { data: { system_prompt: "同段过场刚交代过还在等时，安静等放行，别连着刷话。" } },
      // The file NAME says game; the document says Chat. The gate reads the document.
      [GAME_PRESET]: preset("同段过场刚交代过还在等时，安静等放行就好，别连着刷话车轱辘重复。", {
        name: "测试预设 (Chat Surface)",
      }),
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.deepEqual(
        report.findings.map((finding) => finding.surface),
        ["Chat Surface"],
      );
    },
  );
});

test("two presets claiming one surface block the gate instead of picking one", () => {
  withSyntheticPresets(
    {
      [GAME_PRESET]: preset("站在老农场里按当前工具与地形实际推进农务工作。"),
      [CHAT_PRESET]: preset("坐在屋里火炉边和发小慢慢聊天说话。"),
      [`${PRESET_PATHS.presetsDirectory}/surface-game-again.json`]: preset("另一份声称同样界面的生成预设文档内容。"),
    },
    (root) => {
      const report = evaluatePromptInputDuplication({ root });
      assert.match(String(report.blocked), /^preset_surface_ambiguous:Game Surface:/u);
    },
  );
});

test("a preset declaring no surface is counted and printed, never silently composed", () => {
  withSyntheticPresets(
    {
      [PRESET_PATHS.card]: { data: { system_prompt: "同段过场刚交代过还在等时，安静等放行，别连着刷话。" } },
      [`${PRESET_PATHS.presetsDirectory}/model-only.json`]: {
        name: "测试预设 · 某个模型专用",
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
      assert.equal(report.presetsExamined, 1);
      assert.equal(report.presetsDeclared, 0);
      assert.equal(report.presetsUndeclared, 1);
      assert.deepEqual(report.findings, []);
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
