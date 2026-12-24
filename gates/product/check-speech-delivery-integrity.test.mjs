// red-proof: inject  synthetic `host/src/companion-delivery-pacing.ts` carrying `reaction: { byLanguage: { zh: ["嗯。"] } }` and `host/src/native-companion-content.ts` calling `selectReactionSound` -> asserts `host_forged_companion_speech` (gates/product/check-speech-delivery-integrity.test.mjs)
// red-proof: inject  synthetic prefix concatenation in `host/src/native-companion-content.ts` with a new non-reaction helper name -> asserts `host_forged_companion_speech` (gates/product/check-speech-delivery-integrity.test.mjs)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateSpeechDeliveryIntegrity } from "./check-speech-delivery-integrity.mjs";

const GATE_PATH = resolve(fileURLToPath(new URL("./check-speech-delivery-integrity.mjs", import.meta.url)));

const CLEAN_HOST_FILES = Object.freeze({
  "host/src/companion-delivery-pacing.ts": `
    export type CompanionDeliveryPacing = Readonly<{ typing: null; lengthBudget: null }>;
    export const GAME_DELIVERY_PACING: CompanionDeliveryPacing = Object.freeze({ typing: null, lengthBudget: null });
    export function budgetedSpeechHead(text: string): string { return text; }
    export function budgetedSpeechPieces(text: string): readonly string[] { return [text]; }
  `,
  "host/src/companion-speech-dehydration.ts": `
    export function dehydrateCompanionSpeech(input: string): string {
      return input.replace(/<thinking>[\\s\\S]*?<\\/thinking>/g, "");
    }
  `,
  "host/src/companion-scaffolding.ts": `
    export function removeModelScaffolding(input: string): string {
      return input.replace(/^[ \\t]*---[ \\t]*$/gm, "");
    }
  `,
  "host/src/native-companion-content.ts": `
    import { budgetedSpeechHead } from "./companion-delivery-pacing.js";
    import { dehydrateCompanionSpeech } from "./companion-speech-dehydration.js";
    export function attachNativeCompanionContent(speech: string): string {
      return budgetedSpeechHead(dehydrateCompanionSpeech(speech));
    }
  `,
});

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

function runGateCli(root) {
  return spawnSync(process.execPath, [GATE_PATH, "--root", root], { encoding: "utf8" });
}

test("passes when Host pacing and content modules deliver only model speech through subtraction and truncation", () => {
  withSyntheticHostTree(CLEAN_HOST_FILES, (root) => {
    const report = evaluateSpeechDeliveryIntegrity({ root });
    assert.equal(report.blocked, null);
    assert.deepEqual(report.findings, []);
    assert.ok(report.filesExamined >= Object.keys(CLEAN_HOST_FILES).length);
    assert.ok(report.presentationModulesExamined >= 2);
    assert.ok(report.deliveryModulesExamined >= 2);
  });
});

test("catches pre-fix GAME_DELIVERY_PACING.reaction vocabulary and selectReactionSound injection", () => {
  withSyntheticHostTree(
    {
      ...CLEAN_HOST_FILES,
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
        import { selectReactionSound } from "./companion-delivery-pacing.js";
        export function attachNativeCompanionContent(speech: string): string {
          const reactionSound = (): string | null => "嗯。";
          const emitReaction = async (): Promise<void> => undefined;
          return \`\${reactionSound() ?? ""} \${speech}\`;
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
      assert.ok(kinds.includes("host_forged_companion_speech:synthetic_speech_injection:emitReaction"));
    },
  );
});

test("catches arbitrary prefix concatenation with a new non-reaction helper name", () => {
  withSyntheticHostTree(
    {
      ...CLEAN_HOST_FILES,
      "host/src/native-companion-content.ts": `
        import { budgetedSpeechHead } from "./companion-delivery-pacing.js";
        import { dehydrateCompanionSpeech } from "./companion-speech-dehydration.js";
        const morningOpening = "早安，";
        export function attachNativeCompanionContent(speech: string): string {
          const withOpening = \`\${morningOpening}\${speech}\`;
          return budgetedSpeechHead(dehydrateCompanionSpeech(withOpening));
        }
      `,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.equal(report.blocked, null);
      const concat = report.findings.filter((f) => f.kind === "presentation_text_concatenation");
      assert.equal(concat.length > 0, true, JSON.stringify(report.findings));
      assert.ok(concat.some((f) => f.file === "host/src/native-companion-content.ts"));
      assert.ok(concat.some((f) => f.match.includes("morningOpening") || f.match.includes("withOpening")));
    },
  );
});

test("catches concatenation via + and replacement with Host words in presentation modules", () => {
  withSyntheticHostTree(
    {
      ...CLEAN_HOST_FILES,
      "host/src/native-companion-content.ts": `
        import { dehydrateCompanionSpeech } from "./companion-speech-dehydration.js";
        const prefix = "Hm. ";
        export function attachNativeCompanionContent(speech: string): string {
          return prefix + dehydrateCompanionSpeech(speech);
        }
        export function attachNativeCompanionContentV2(speech: string): string {
          return dehydrateCompanionSpeech(speech).replace(/^/, "好了，");
        }
      `,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.equal(report.blocked, null);
      const kinds = report.findings.map((f) => f.kind);
      assert.ok(kinds.includes("presentation_text_concatenation"), JSON.stringify(report.findings));
      assert.ok(kinds.includes("presentation_text_replacement"), JSON.stringify(report.findings));
    },
  );
});

test("CLI exits 1 and names findings for an injected prefix concatenation", () => {
  withSyntheticHostTree(
    {
      ...CLEAN_HOST_FILES,
      "host/src/native-companion-content.ts": `
        import { dehydrateCompanionSpeech } from "./companion-speech-dehydration.js";
        const prefix = "哎呀，";
        export function attachNativeCompanionContent(speech: string): string {
          return \`\${prefix}\${dehydrateCompanionSpeech(speech)}\`;
        }
      `,
    },
    (root) => {
      const res = runGateCli(root);
      assert.equal(res.status, 1, `${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout, /speech_delivery_integrity examined_files=\d+/u);
      assert.match(
        res.stdout,
        /host_forged_companion_speech:host\/src\/native-companion-content\.ts:\d+:presentation_text_concatenation:/u,
      );
      assert.match(res.stdout, /findings=[1-9]\d*/u);
    },
  );
});

test("CLI exits 2 blocked on an unreadable Host source and reports it as a finding", () => {
  withSyntheticHostTree(
    {
      ...CLEAN_HOST_FILES,
      "host/src/broken-source.ts": `export const = ;`,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.equal(report.blocked, "unreadable_sources:count=1");
      assert.ok(
        report.findings.some(
          (f) => f.code === "speech_delivery_integrity_unreadable" && f.kind === "syntax_diagnostic",
        ),
        JSON.stringify(report.findings),
      );
      const res = runGateCli(root);
      assert.equal(res.status, 2, `${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout, /speech_delivery_integrity_blocked: unreadable_sources:count=1/u);
    },
  );
});

test("blocks with exit 2 when Host delivery seam modules are absent", () => {
  withSyntheticHostTree(
    {
      "host/src/other.ts": `export const OK = true;`,
    },
    (root) => {
      const report = evaluateSpeechDeliveryIntegrity({ root });
      assert.match(report.blocked ?? "", /^empty_population:/u);
      const res = runGateCli(root);
      assert.equal(res.status, 2);
      assert.match(`${res.stdout}\n${res.stderr}`, /speech_delivery_integrity_blocked:/u);
    },
  );
});
