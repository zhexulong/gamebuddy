import assert from "node:assert/strict";
import { collapseWhitespace } from "./test-support/source-shape.test-support.js";

/**
 * One action's own sentence in `game-tools.ts`, as source.
 *
 * <p>
 * THE SENTENCE TABLE IS WHERE A TOOL'S WORDS LIVE NOW. `createStardewActionTools` used to carry a per-action presentation
 * object (`  express_emote: Object.freeze({ label: …, description: … })`), and two readings sliced that object out of the
 * declaration: `game-surface-prompt-floor.test.ts` for the route the floor has to state, `identity-profile.test.ts` for the
 * tool names a description mentions. `DECLARED_ACTION_TOOL_DESCRIPTIONS` replaced the objects, and both readers kept
 * looking for a shape that no longer existed, so each reported "game-tools.ts declares no presentation for express_emote"
 * about a sentence sitting a few hundred lines away. One reader, one place: the declared sentence is what the mount
 * passes, and `action-tool-presentation-derivation.test.ts` holds the two byte-equal.
 * </p>
 */
export function presentationSentence(source: string, actionId: string): string {
  const shape = collapseWhitespace(source);
  const table = shape.indexOf("DECLARED_ACTION_TOOL_DESCRIPTIONS");
  assert.notEqual(table, -1, "game-tools.ts declares no sentence table, so no tool can mount with words");
  const escaped = actionId.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const row = new RegExp(
    `(?:^|[^A-Za-z0-9_$])${escaped}\\s*:\\s*(["'\`])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1`,
    "u",
  ).exec(shape.slice(table));
  assert.ok(row !== null, `game-tools.ts declares no presentation for ${actionId}, so its tool mounts with no words`);
  const quote = row[1];
  let sentence = row[2];
  assert.ok(sentence !== undefined, `the ${actionId} row carries words`);
  if (quote === "`") {
    sentence = sentence.replaceAll(/\$\{([A-Za-z_$][\w$]*)\}/gu, (_, name: string) => {
      const declaration = new RegExp(`const ${name} = (["'])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1`, "u").exec(shape);
      assert.ok(declaration?.[2] !== undefined, `game-tools.ts does not declare the template constant ${name}`);
      return declaration[2];
    });
    sentence = sentence.replaceAll(/\\`/gu, "`").replaceAll(/\\"/gu, '"');
  }
  return sentence;
}
