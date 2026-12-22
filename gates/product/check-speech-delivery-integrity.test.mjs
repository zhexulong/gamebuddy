// red-proof: history  pre-fix `host/src/companion-delivery-pacing.ts` + `host/src/native-companion-content.ts` -> asserts `host_forged_companion_speech` (gates/product/check-speech-delivery-integrity.test.mjs)
// red-proof: inject  synthetic `byLanguage` interjection table and `selectReactionSound` helper -> asserts `host_forged_companion_speech` (gates/product/check-speech-delivery-integrity.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateSpeechDeliveryIntegrity } from "./check-speech-delivery-integrity.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-speech-delivery-integrity.mjs", import.meta.url)));

function withSyntheticHostTree(files, fn) {
  const root = mkdtempSync(join(tmpdir(), "speech-delivery-integrity-"));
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

test("passes when Host pacing and content modules deliver only model speech without reaction interjections", () => {
  withSyntheticHostTree(
    {
      "host/src/companion-delivery-pacing.ts": `
        export type CompanionDeliveryPacing = Readonly<{ typing: null; lengthBudget: null }>;
        export const GAME_DELIVERY_PACING: CompanionDeliveryPacing = Object.freeze({ typing: null, lengthBudget: null });
      `,
      "host/src/native-companion-content.ts": `
        export function commitTurnBubble(speech: string): string {
          return speech;
        }
      `,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.equal(report.blocked, null);
      assert.deepEqual(report.findings, []);
    },
  );
});

test("catches pre-fix GAME_DELIVERY_PACING.reaction vocabulary and selectReactionSound injection", () => {
  withSyntheticHostTree(
    {
      "host/src/companion-delivery-pacing.ts": `
        export type CompanionReactionPace = Readonly<{ byLanguage: Readonly<Record<string, readonly string[]>> }>;
        export type CompanionDeliveryPacing = Readonly<{ typing: null; reaction: CompanionReactionPace | null; lengthBudget: null }>;
        export const GAME_DELIVERY_PACING: CompanionDeliveryPacing = Object.freeze({
          typing: null,
          reaction: Object.freeze({ byLanguage: Object.freeze({ zh: Object.freeze(["嗯。", "唔。", "哦。", "欸。"]) }) }),
          lengthBudget: null,
        });
        export function selectReactionSound(seed: string, locale: string, pace: CompanionReactionPace): string | null {
          return pace.byLanguage[locale]?.[0] ?? null;
        }
      `,
      "host/src/native-companion-content.ts": `
        export function attachNativeCompanionContent() {
          const reactionSound = (): string | null => "嗯。";
          return reactionSound;
        }
      `,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.equal(report.blocked, null);
      const kinds = report.findings.map((f) => `${f.code}:${f.kind}:${f.match}`);
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_interjection_vocabulary:CompanionReactionPace"));
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_interjection_vocabulary:byLanguage"));
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_interjection_vocabulary:reaction"));
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_speech_injection:selectReactionSound"));
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_speech_injection:reactionSound"));
    },
  );
});

test("blocks with exit 2 when Host delivery seam modules are absent", () => {
  withSyntheticHostTree(
    {
      "host/src/other.ts": `export const OK = true;`,
    },
    (root) => {
      const res = spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
      assert.equal(res.status, 2);
      assert.match(`${res.stdout}\n${res.stderr}`, /speech_delivery_integrity_blocked:/u);
    },
  );
});
