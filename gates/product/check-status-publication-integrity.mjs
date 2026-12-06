#!/usr/bin/env node
/**
 * A status or lifecycle fact may not be published from a `finally` block, and every state a player is told must be
 * published by the path that knows the outcome.
 *
 * <p>
 * WHY. `finally` runs for the ending AND for the throw, so a publication there is a claim made without knowing which one
 * happened. The measured cost (2026-12-06, `host-service.ts`): `#flushTurn`'s finally published `idle` on the way out of a
 * 429, the caller's catch then published `provider_error`, and the notice dedupe in `#presentProviderFailure` returned
 * early on the second failure of one class - so from the second refusal onward the capsule stayed GREEN over a provider
 * that was still refusing. Nothing threw, no test failed, and the only artifact was a colour on screen.
 * </p>
 *
 * <p>
 * THE POPULATION IS DERIVED FROM THE AST, not from a list here: every function in `host/src` that contains a `try`
 * statement with a `finally` block. The property is one line long - no call whose callee is a status/lifecycle publisher
 * appears inside that finally - and the population is printed every run, so a walk that stops recognising the tree is
 * visible instead of silently green.
 * </p>
 *
 * <p>
 * WHAT THIS DOES NOT CLAIM: a publisher may appear in `catch` AND in `try` (that is normal: success and failure really are
 * two outcomes). The prohibition is on the branch that cannot tell them apart. The interlacing behaviour - fail after
 * fail, STOP preemption, A-start/B-arrive/A-end - is asserted by `host-service.test.ts`, and this gate names the shape that
 * let those orders go wrong.
 * </p>
 *
 * <p>
 * HISTORICAL RED PROOF: `--root <export of 49dd45b9b^>` fails with `#flushTurn` publishing from its finally. The current
 * tree passes.
 * </p>
 * red-proof: history  `--root <export of 49dd45b9b^>` -> `#present publishes #publishCompanionStatus from a finally` - the shape (measured on `49dd45b9b^` as `host-service.ts:1693`) that left a green dot over a refusing provider (host/src/host-service.test.ts)
 */
// source-invariant: Whether a status is published from a `finally` is a control-flow fact inside a private method's body, which TypeScript will not reject: `#flushTurn` published `idle` on the way out of a 429 and the caller's catch could not repaint it. The AST is the only reader that can see the branch a publication sits in.
// source-expiry: when the Host publishes status through a single typed transition table whose terminal states are exhaustive - then a `finally` cannot name one
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT = rootArgument >= 0 && process.argv[rootArgument + 1] ? join(process.cwd(), process.argv[rootArgument + 1]) : REPOSITORY_ROOT;

const typescript = createRequire(join(REPOSITORY_ROOT, "host", "package.json"))("typescript");
const HOST_SOURCE = join(MEASURED_ROOT, "host", "src");

/** …and specifically about the companion's own status and lifecycle, which is what a player reads. */
const STATUS_PUBLISHER =
  /^#?(?:publish|announce|deliver|present|settle|emit|push)(?:Companion)?(?:Status|State|Stop|RunTermination|ProviderFailure|ProviderWait)/u;
/** A write to a state field is the same claim as a call: the two spellings of "this is her state now". */
const STATE_FIELD_WRITE = /^#?\w*(?:Status|State|Lifecycle)$/u;

function typescriptFiles(directory) {
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const state = statSync(path);
      if (state.isDirectory()) {
        if (entry === "node_modules" || entry === "dist" || entry === "dist-test") continue;
        walk(path);
      } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts") && !entry.endsWith(".d.ts")) {
        found.push(path);
      }
    }
  };
  walk(directory);
  return found.sort();
}

export function check(root) {
  const HOST_SOURCE = join(root, "host", "src");
  const files = typescriptFiles(HOST_SOURCE);
  const findings = [];
  let examinedFunctions = 0;
  let examinedFinallyBlocks = 0;

  for (const path of files) {
    const sourceFile = typescript.createSourceFile(path, readFileSync(path, "utf8"), typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TS);
    const visit = (node) => {
      if (
        (typescript.isMethodDeclaration(node) || typescript.isFunctionDeclaration(node) || typescript.isFunctionExpression(node) || typescript.isArrowFunction(node)) &&
        node.body !== undefined
      ) {
        examinedFunctions += 1;
        const owner = node.name === undefined ? "(anonymous)" : node.name.getText(sourceFile);
        const walk = (inner) => {
          if (typescript.isTryStatement(inner) && inner.finallyBlock !== undefined) {
            examinedFinallyBlocks += 1;
            const inspect = (branch) => {
              // A STATE FIELD WRITTEN HERE IS THE SAME CLAIM IN THE OTHER SPELLING: a `finally` that assigns
              // `#companionStatus = "idle"` says "this is her state now" without knowing whether the try threw.
              if (
                typescript.isBinaryExpression(branch) &&
                typescript.isPropertyAccessExpression(branch.left) &&
                // ONE OF THE ASSIGNMENT OPERATORS, not a comparison: `x === value` READS the field.
                typescript.isAssignmentOperator(branch.operatorToken.kind)
              ) {
                const field = branch.left.name.getText(sourceFile);
                if (STATE_FIELD_WRITE.test(field)) {
                  const line = sourceFile.getLineAndCharacterOfPosition(branch.getStart(sourceFile)).line + 1;
                  findings.push(
                    `${relative(root, path).replaceAll("\\", "/")}:${String(line)}: ${owner} writes ${field} from a finally`,
                  );
                }
              }
              if (typescript.isCallExpression(branch) && typescript.isPropertyAccessExpression(branch.expression)) {
                const callee = branch.expression.name.getText(sourceFile);
                if (STATUS_PUBLISHER.test(callee)) {
                  const line = sourceFile.getLineAndCharacterOfPosition(branch.getStart(sourceFile)).line + 1;
                  findings.push(
                    `${relative(root, path).replaceAll("\\", "/")}:${String(line)}: ${owner} publishes ${callee} from a finally`,
                  );
                }
              }
              typescript.forEachChild(branch, inspect);
            };
            inspect(inner.finallyBlock);
          }
          typescript.forEachChild(inner, walk);
        };
        walk(node.body);
      }
      typescript.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  return { findings, examined: { files: files.length, functions: examinedFunctions, finallyBlocks: examinedFinallyBlocks } };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`). Guarded, so a test importing `check`
// does not measure the repository and cannot set this process's exit code as a side effect of being imported.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, examined } = check(MEASURED_ROOT);
  const summary = {
    gate: "status_publication_integrity/v1",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    findings,
  };
  if (examined.files === 0 || examined.finallyBlocks === 0) {
    console.log(
      JSON.stringify({
        gate: "status_publication_integrity/v1",
        status: "blocked",
        reason: examined.files === 0 ? "population_empty" : "no_finally_blocks_examined",
        examined,
      }),
    );
    process.exitCode = 2;
  } else if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(summary));
  }
}
