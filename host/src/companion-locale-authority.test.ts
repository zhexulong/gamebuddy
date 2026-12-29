import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildGameCompanionSystemPrompt } from "./game-surface-prompt-floor.js";
import { STARDEW_AMBER_COMPANION_PRESET } from "./extensions/stardew/default-companion-preset.js";
import { readSourceShape } from "./test-support/source-shape.test-support.js";

/**
 * ONE ANSWER TO "WHICH LANGUAGE", ON THE RUN THAT LOST IT.
 *
 * <p>
 * `paired-verify-24` produced a Game session whose prompt said `【User】` and installed the ENGLISH input header, while the
 * same runtime wrote `"language": "zh"` into its own Magic Context config. Both facts came from the same run, so the run
 * had two answers to one question: `runtime-core.internal.ts` resolved the language for Magic Context through
 * `resolveCompanionLocale(root)` and read `presentation?.profile.locale` DIRECTLY for the system prompt and the preset's
 * macro table. A Game run admits a desktop presentation only when a desktop surface did, so a run driven without one took
 * the un-fallbacked spelling and the companion was told her partner's word is `User`.
 * </p>
 * <p>
 * WHAT THIS ASSERTION IS. `presentation?.profile.locale` is the admitted locale, and it may be READ in exactly one place -
 * the argument that hands it to the resolver. A second read is a second spelling of the same fact, and the day it appears
 * it can disagree with the first only on the runs where presentation is absent, which is precisely the population no
 * prompt-reading test reaches. The reading is of a DECLARATION (one call site of one resolver), not of prose.
 * </p>
 * <p>
 * WHAT IT DOES NOT COVER. The resolver's own behaviour (a stored preference, a corrupt record, the default) is
 * `settings/player-preference-store.test.ts`'s. This gate is the count of READERS.
 * </p>
 */

// source-invariant: `runtime-core.internal.ts` reads `presentation?.profile.locale` exactly once, as the admitted argument of
// `resolveCompanionLocale`. A second reader of the admitted locale is the defect that dropped the run's language.
// source-expiry: none - the file this reads is this repository's own Host construction, and it is read for a declaration
// (one resolver call site), not for wording.

/** The Host's source tree, found the same way the other source-reading gates find the repository root. */
function hostSourceRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development")))
      return join(directory, "host", "src");
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository root not found from ${start}`);
    directory = parent;
  }
}

const HOST_SOURCE = hostSourceRoot(dirname(fileURLToPath(import.meta.url)));

const RUNTIME_CORE = readSourceShape(join(HOST_SOURCE, "runtime-core.internal.ts"));

const ADMITTED_LOCALE_READ = /presentation\?\.profile\.locale/gu;

function occurrences(text: string, pattern: RegExp): number {
  return text.match(new RegExp(pattern.source, pattern.flags))?.length ?? 0;
}

test("the admitted presentation locale is read once, as the resolver's argument", () => {
  const reads = occurrences(RUNTIME_CORE.shape, ADMITTED_LOCALE_READ);
  assert.equal(
    reads,
    1,
    `runtime-core.internal.ts reads \`presentation?.profile.locale\` ${String(reads)} times; it may be read only as ` +
      `the admitted argument of resolveCompanionLocale, because a second reader has no fallback when no presentation ` +
      `was admitted (that is how paired-verify-24 sent \`{{user}}\` as "User" while its Magic Context config said zh)`,
  );
  assert.match(
    RUNTIME_CORE.shape,
    /resolveCompanionLocale\(paths\.root, presentation\?\.profile\.locale\)/u,
    "the admitted locale must be handed to resolveCompanionLocale, which owns the fallback to the player's choice",
  );
});

test("both surfaces' prompts are built from the one resolved locale", () => {
  assert.match(
    RUNTIME_CORE.shape,
    /buildChatCompanionSystemPrompt\(input\.profile, input\.locale,/u,
    "the Chat prompt must be built from the resolved locale, never from the admitted one",
  );
  assert.match(
    RUNTIME_CORE.shape,
    /buildGameCompanionSystemPrompt\(\s*input\.profile,\s*input\.locale,/u,
    "the Game prompt must be built from the resolved locale, never from the admitted one",
  );
  assert.match(
    RUNTIME_CORE.shape,
    /assembleSurfaceCompanionSystemPrompt\(\{\s*runtimeSurface,\s*profile,\s*locale: companionLocale,/u,
    "the surface prompt assembler must receive the resolved locale from the one resolver call",
  );
});

test("the Game prompt renders the Chinese player word when it is built for zh-CN", () => {
  // The product-level consequence, held on the builder the runtime installs: the shipped card's `{{user}}` is `你` in a
  // Chinese run, and the input header is Chinese. This is the reading `paired-verify-24` failed.
  const prompt = buildGameCompanionSystemPrompt(STARDEW_AMBER_COMPANION_PRESET.profile, "zh-CN");
  assert.doesNotMatch(prompt, /\bUser\b/u, "a zh-CN Game prompt must not carry the English player word");
  assert.match(prompt, /【消息格式】/u, "a zh-CN Game prompt installs the Chinese input header");
});
