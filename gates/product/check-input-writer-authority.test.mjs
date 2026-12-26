// red-proof: inject  replaying pre-fix `companion-loop.ts` `"世界需要的话就行动，不必对着看不见的聊天说话。"` and `game-world-vocabulary.ts` `"不必再排"` -> asserts `input_writer_declares_an_owner` (gates/product/check-input-writer-authority.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateInputWriterAuthority } from "./check-input-writer-authority.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-input-writer-authority.mjs", import.meta.url)));

function withSyntheticWriters(files, fn) {
  const root = mkdtempSync(join(tmpdir(), "input-writer-authority-"));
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

test("passes when runtime writers state only factual world state without unauthored disclaimers", () => {
  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `
        export function deliverOnly(text: string): string {
          return text;
        }
      `,
      "host/src/game-world-vocabulary.ts": `
        export const LABEL = "旁边的人";
      `,
      "host/src/event-pump.ts": `
        export const MSG = "你好 [在 Farm (64,14) 面朝东 (65,14)]";
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("catches unauthored speechSurfaceStatement, medium hint, and world-vocabulary disclaimers as input_writer_declares_an_owner", () => {
  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `
        export function speechSurfaceStatement(): string {
          return "这一回合你的话不会显示给玩家。";
        }
      `,
      "host/src/game-world-vocabulary.ts": `
        export const LABELS = { otherFarmers: "旁边的人（不是动作的目标）" };
        export const QUEUED = "其中 2 格已在队列中";
      `,
      "host/src/event-pump.ts": `
        export const HINT = "（你的话只有写在游戏聊天里，对方才听得到）";
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      const kinds = report.findings.map((f) => `${f.code}:${f.kind}`);
      assert.ok(kinds.filter((k) => k === "input_writer_declares_an_owner:unauthored_disclaimer").length >= 4);
    },
  );
});

test("catches pre-fix companion-loop behavioral speech directive as input_writer_declares_an_owner", () => {
  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `
        export function speechSurfaceStatement(): string {
          return "这一回合你的话不会显示给玩家。世界需要的话就行动，不必对着看不见的聊天说话。";
        }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      const kinds = report.findings.map((f) => `${f.code}:${f.kind}`);
      assert.ok(kinds.includes("input_writer_declares_an_owner:speech_mandate"));
      assert.ok(kinds.includes("input_writer_declares_an_owner:action_mandate"));
    },
  );
});

test("catches world-vocabulary scheduling and target-interaction directives as input_writer_declares_an_owner", () => {
  withSyntheticWriters(
    {
      "host/src/game-world-vocabulary.ts": `
        export const LABELS = { otherFarmers: "旁边的人（可以走过去，但不能把他当作动作目标）" };
        export const QUEUED = "其中 2 格已经在做了，不必再排";
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      const kinds = new Set(report.findings.map((f) => f.kind));
      assert.ok(kinds.has("action_mandate"));
      assert.ok(kinds.has("unauthored_disclaimer"));
      assert.ok(report.findings.every((f) => f.code === "input_writer_declares_an_owner"));
    },
  );
});

test("exits 2 blocked when no runtime writer sources exist", () => {
  const root = mkdtempSync(join(tmpdir(), "input-writer-authority-empty-"));
  try {
    const res = spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.match(res.stdout, /input_writer_authority_blocked/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches behavioral directives even inside newly added unlisted host/src modules", () => {
  withSyntheticWriters(
    {
      "host/src/unlisted-new-writer.ts": `
        export const WRAPPER = "（你的话只有写在游戏聊天里，对方才听得到）";
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.blocked, null);
      assert.equal(report.filesExamined, 1);
      assert.ok(report.findings.some((f) => f.file === "host/src/unlisted-new-writer.ts"));
    },
  );
});

test("catches external proactiveness wrapper dials that govern companion talkativeness in code", () => {
  withSyntheticWriters(
    {
      "host/src/companion-proactiveness.ts": `
        export const PROACTIVENESS_LEVELS = ["chatty", "normal", "quiet"] as const;
        export const cadenceMultiplier = 0.6;
        export function suppressCalmIdleIntention() { return "quiet_mode"; }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      const kinds = new Set(report.findings.map((f) => f.kind));
      assert.ok(kinds.has("behavioral_wrapper_dial"));
      assert.ok(report.findings.some((f) => f.match === "cadenceMultiplier"));
      assert.ok(report.findings.some((f) => f.match === "suppressCalmIdleIntention"));
      assert.ok(report.findings.some((f) => f.match === "quiet_mode"));
    },
  );
});

test("catches English Layer 4 list formatting and line-phrase bans placed in Host code", () => {
  withSyntheticWriters(
    {
      "host/src/game-surface-prompt-floor.ts": `
        export const RULE = "No bulleted or numbered lists, and cutscenes never enter her lines.";
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(
        report.findings.some((f) => f.kind === "persona_command" && f.file === "host/src/game-surface-prompt-floor.ts"),
        true,
      );
    },
  );
});

test("catches subtractive style-police cliché blacklists in tools/lib gates", () => {
  withSyntheticWriters(
    {
      "tools/lib/fake-style-gate.mjs": `
        export const ANTI_AI_SLOP_RULES = Object.freeze([]);
        export function assessAirpStyleCleanliness(text) { return { ok: true, text }; }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.blocked, null);
      assert.equal(report.findings.filter((f) => f.kind === "subtractive_style_police").length >= 2, true);
    },
  );
});

test("catches cross-layer prose coaching inside vendor magic-context injection blocks and passes factual schema", () => {
  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `export const OK = "ok";`,
      "vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts": `
        const REUNION_RECALL_DIRECTION = "趁见面顺口提一句，别像背档案一样。";
        function buildEmotionalAftermathBlock(note: { id: number; content: string }, stance: string) {
          return \`<emotional-aftermath>\\nstance: \${stance}\\n- #\${note.id} (EMOTIONAL_AFTERMATH): \${note.content}\\n别急着笑脸迎人。\\n</emotional-aftermath>\`;
        }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.vendorBlocksExamined, 2);
      const prose = report.findings.filter((f) => f.kind === "vendor_injection_prose");
      assert.ok(prose.some((f) => f.match.includes("REUNION_RECALL_DIRECTION")));
      assert.ok(prose.some((f) => f.match.includes("别急着笑脸迎人")));
    },
  );

  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `export const OK = "ok";`,
      "vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts": `
        const REUNION_RECALL_DIRECTION = "";
        const SCENE_CUE_BEHAVIOUR_DIRECTION = "";
        const WORLD_DRIVE_RECALL_DIRECTION = "";
        function buildEmotionalAftermathBlock(note: { id: number; content: string }, stance: string) {
          return \`\${OPEN}\\nstance: \${stance}\\n- #\${String(note.id)} (EMOTIONAL_AFTERMATH): \${note.content}\\n\${CLOSE}\`;
        }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.vendorBlocksExamined, 4);
      assert.deepEqual(report.findings, []);
    },
  );

  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `export const OK = "ok";`,
      "vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts": `
        function ongoingSensoryNoteHits(notes: readonly { id: number; content: string }[]) {
          return notes.map((note) => ({
            id: note.id,
            category: "ONGOING_NOTE",
            content: \`\${note.content}（心里正惦记着这件小事，眼前景致正对上：这回合只要开口说话，就先自然带出这半句）\`,
          }));
        }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.vendorBlocksExamined, 1);
      const prose = report.findings.filter((f) => f.kind === "vendor_injection_prose");
      assert.ok(prose.some((f) => f.match.includes("心里正惦记着")));
    },
  );

  withSyntheticWriters(
    {
      "host/src/companion-loop.ts": `export const OK = "ok";`,
      "vendor/magic-context/packages/pi-plugin/src/auto-search-pi.ts": `
        function ongoingSensoryNoteHits(notes: readonly { id: number; content: string }[]) {
          return notes.map((note) => ({
            id: note.id,
            category: "ONGOING_NOTE",
            content: note.content,
          }));
        }
      `,
    },
    (root) => {
      const report = evaluateInputWriterAuthority({ root });
      assert.equal(report.vendorBlocksExamined, 1);
      assert.deepEqual(report.findings, []);
    },
  );
});
