// red-proof: inject (1) copying a 3+ string closed vocabulary across 2 files -> `untracked_closed_vocabulary_copy`; (2) removing a resolved seam leaving stale baseline -> `stale_closed_vocabulary_baseline`; (3) `--no-baseline` on real repo exposes existing untracked copies; (4) empty tree -> exit 2 (`blocked`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateClosedVocabularySeams } from "./check-closed-vocabulary-seams.mjs";
import { RUNNER_REQUIREMENT_DECLARATION_NAMES } from "../../tools/lib/fixture-action-coverage.mjs";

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

test("a smoke runner's declared requirement is a subset assertion against its fixture, under every spelling", () => {
  // The runner asserts that the actions its run needs are granted by the fixture (the deny lists are that set's
  // complement), and `gates/stardew/check-stardew-fixture-action-coverage.mjs` checks every spelling of that assertion
  // against `fixtureActions(action)`. Listing a set the fixture also lists is therefore agreement, not a second
  // authority: `bad179525` renamed `travel` to `enter_exit` inside one runner's requirement, moved its token set onto
  // the fixture's, and this gate reported the agreement while it had reported nothing about the disagreement replaced.
  const root = mkdtempSync(join(tmpdir(), "closed-vocab-runner-requirement-"));
  try {
    mkdirSync(join(root, "tools", "lib"), { recursive: true });
    writeFileSync(
      join(root, "tools", "lib", "fixture.mjs"),
      'export function fixtureActions(action) {\n  if (action === "feed_animal") return ["move_to_tile", "enter_exit", "feed_animal"];\n  return [];\n}\n',
    );
    assert.ok(RUNNER_REQUIREMENT_DECLARATION_NAMES.length > 0);
    for (const spelling of RUNNER_REQUIREMENT_DECLARATION_NAMES) {
      writeFileSync(
        join(root, "tools", `run-${spelling.toLowerCase()}-smoke.mjs`),
        `const ${spelling} = ["move_to_tile", "enter_exit", "feed_animal"];\nconst config = { ${spelling}: ["move_to_tile", "enter_exit", "feed_animal"] };\n`,
      );
    }
    const result = evaluateClosedVocabularySeams(root, { useBaseline: true });
    assert.deepEqual(result.newFindings, [], JSON.stringify(result.newFindings));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the narrowing is scoped to the coverage authority's names, so a duplicated domain in a runner is still reported", () => {
  const root = mkdtempSync(join(tmpdir(), "closed-vocab-runner-domain-"));
  try {
    mkdirSync(join(root, "tools", "lib"), { recursive: true });
    writeFileSync(
      join(root, "tools", "lib", "seasons.mjs"),
      'export const SEASON_NAMES = ["fall", "spring", "summer", "winter"];',
    );
    writeFileSync(
      join(root, "tools", "run-scenario-smoke.mjs"),
      'const SCENARIO_SEASONS = ["fall", "spring", "summer", "winter"];',
    );
    const result = evaluateClosedVocabularySeams(root, { useBaseline: true });
    assert.ok(
      result.newFindings.some(
        (f) => f.code === "untracked_closed_vocabulary_copy" && f.detail.includes("fall|spring|summer|winter"),
      ),
      JSON.stringify(result.newFindings),
    );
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
