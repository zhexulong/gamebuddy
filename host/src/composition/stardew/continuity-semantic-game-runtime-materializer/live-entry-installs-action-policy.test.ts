import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const emittedRoot = resolve(here, "../../..");
const repositoryRoot = resolve(here, "../../../..");

/**
 * THE LIVE ENTRY INSTALLS THE ACTION-POLICY CATALOGUE, and this test never uses the unit-test preload to say so.
 *
 * <p>
 * Measured 2026-12-10: `a289273e4` installed the catalogue at `main.ts`, `desktop-host-composition.ts`, the preview root and
 * `compiled-test-bootstrap.mjs` - so 553 compiled test files passed while every live run died. `action_policy_catalogue_not_installed`
 * fired 11 times in `337333d7`, 15 in `36a999cc`, 16 in `a5a59ddf` and 26 in `86d47ab2`, each time as an assistant
 * `stopReason: "error"` that executed no tool and burned minutes of the game day.
 * </p>
 *
 * <p>
 * WHY A CHILD PROCESS. The bootstrap preload (`host/scripts/compiled-test-bootstrap.mjs`) installs the catalogue for every test
 * file, so an in-process assertion would pass whether or not the live entry does anything. The child is started WITHOUT that
 * preload and asks the same question the live runner asks: build the runtime materializer, then read a policy answer. The
 * assertion is on the ANSWER, not on the source text - an install call that is present but never reached fails here.
 * </p>
 */
const probe = `
const { pathToFileURL } = await import("node:url");
const materializerModule = await import(pathToFileURL(process.env.GAMEBUDDY_MATERIALIZER).href);
const policyModule = await import(pathToFileURL(process.env.GAMEBUDDY_POLICY).href);
materializerModule.createHostGameRuntimeMaterializer({});
process.stdout.write(JSON.stringify({ emote: policyModule.isExpressionOnlyAction("express_emote") }));
`;

test("the live runtime entry installs the action-policy catalogue without the unit-test preload", async () => {
  const materializer = join(
    emittedRoot,
    "composition",
    "stardew",
    "continuity-semantic-game-runtime-materializer",
    "continuity-semantic-game-runtime-materializer.js",
  );
  const policy = join(emittedRoot, "action-policy", "action-policy.js");
  assert.ok(existsSync(materializer), `build it with \`pnpm --dir host build:test\`: ${materializer} is absent`);
  assert.ok(existsSync(policy), `build it with \`pnpm --dir host build:test\`: ${policy} is absent`);

  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", probe], {
    env: { ...process.env, GAMEBUDDY_MATERIALIZER: materializer, GAMEBUDDY_POLICY: policy },
    cwd: repositoryRoot,
  });
  const reading = JSON.parse(stdout);
  assert.equal(
    reading.emote,
    true,
    "creating the live runtime materializer must install the Stardew catalogue, or every live run dies with action_policy_catalogue_not_installed",
  );
});
