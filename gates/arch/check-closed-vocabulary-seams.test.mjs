// red-proof: inject (1) copying a 3+ string closed vocabulary across 2 files -> `untracked_closed_vocabulary_copy`; (2) removing a resolved seam leaving stale baseline -> `stale_closed_vocabulary_baseline`; (3) `--no-baseline` on real repo exposes existing untracked copies; (4) empty tree -> exit 2 (`blocked`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateClosedVocabularySeams } from "./check-closed-vocabulary-seams.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "arch", "check-closed-vocabulary-seams.mjs");

test("check-closed-vocabulary-seams passes cleanly with tightening baseline", () => {
  const result = evaluateClosedVocabularySeams(REPO, { useBaseline: true });
  assert.equal(result.status, "passed", JSON.stringify([...result.newFindings, ...result.staleBaseline]));
  assert.ok(result.filesExamined > 0);
});

test("check-closed-vocabulary-seams --no-baseline surfaces real untracked multi-authority copies", () => {
  const result = evaluateClosedVocabularySeams(REPO, { useBaseline: false });
  assert.equal(result.status, "failed");
  assert.ok(
    !result.untrackedMultiFile.some((s) => s.key === "background|hidden|minimized|visible"),
    "stardew-production-lifecycle-coordinator no longer carries inline windowMode copy",
  );
  assert.ok(
    !result.untrackedMultiFile.some((s) => s.key === "accepted|revoked|undecided"),
    "VoiceCloudTtsConsent now derives from contracts/player-preference-consent-states.v1.json",
  );
  assert.ok(
    !result.untrackedMultiFile.some((s) => s.key === "ambiguous_cursor|epoch_changed|gap|restart"),
    "chat event stream resync reasons now derive from contracts/chat-event-stream-resync-reasons.v1.json",
  );
  assert.ok(
    !result.untrackedMultiFile.some(
      (s) => s.key === "context_overflow|credential_rejected|endpoint_unreachable|model_not_served|rate_limited",
    ),
    "provider failure classes now derive from contracts/provider-failure-classes.v1.json",
  );
  assert.ok(
    !result.untrackedMultiFile.some(
      (s) => s.key === "interrupted|no_visible_presentation|runtime_unavailable|storage_unavailable",
    ),
    "turn terminal failure reasons now derive from contracts/turn-terminal-failure-reasons.v1.json",
  );
  assert.ok(
    !result.untrackedMultiFile.some((s) => s.key === "characters|chat|memory"),
    "tavern navigation item ids now derive from contracts/tavern-navigation-item-ids.v1.json",
  );
  assert.ok(
    !result.untrackedMultiFile.some((s) => s.key === "high|low|max|medium|minimal|off|xhigh"),
    "model thinking levels now derive from contracts/model-thinking-levels.v1.json",
  );
  assert.ok(
    result.untrackedMultiFile.some((s) => s.key === "A-ai-client|A-ai-probe|A-host"),
    "expected remaining baselined multi-authority copies to remain discovered until unified",
  );
});

test("red proof: adding an untracked duplicate union/array across two files fails by name", () => {
  const root = mkdtempSync(join(tmpdir(), "closed-vocab-dup-"));
  try {
    mkdirSync(join(root, "host", "src"), { recursive: true });
    mkdirSync(join(root, "dialogue-web", "src"), { recursive: true });
    writeFileSync(join(root, "host", "src", "a.ts"), 'export type FooMode = "alpha_one" | "beta_two" | "gamma_three";');
    writeFileSync(
      join(root, "dialogue-web", "src", "b.ts"),
      'export const FOO_MODES = ["alpha_one", "beta_two", "gamma_three"] as const;',
    );
    const result = evaluateClosedVocabularySeams(root, { useBaseline: true });
    assert.equal(result.status, "failed");
    assert.ok(
      result.newFindings.some(
        (f) => f.code === "untracked_closed_vocabulary_copy" && f.detail.includes("alpha_one|beta_two|gamma_three"),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: resolving a baselined duplicate without deleting its entry triggers stale_closed_vocabulary_baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "closed-vocab-stale-"));
  try {
    mkdirSync(join(root, "host", "src"), { recursive: true });
    mkdirSync(join(root, "tools"), { recursive: true });
    writeFileSync(
      join(root, "host", "src", "a.ts"),
      'export const FOO_MODES = ["alpha_one", "beta_two", "gamma_three"] as const;',
    );
    writeFileSync(
      join(root, "tools", "closed-vocabulary-seams-baseline.json"),
      JSON.stringify({
        seams: [
          {
            key: "alpha_one|beta_two|gamma_three",
            files: ["host/src/a.ts", "dialogue-web/src/b.ts"],
          },
        ],
      }),
    );
    const result = evaluateClosedVocabularySeams(root, { useBaseline: true });
    assert.equal(result.status, "failed");
    assert.ok(result.staleBaseline.some((f) => f.code === "stale_closed_vocabulary_baseline"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero population exits 2 rather than passing vacuously", () => {
  const root = mkdtempSync(join(tmpdir(), "closed-vocab-empty-"));
  try {
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
