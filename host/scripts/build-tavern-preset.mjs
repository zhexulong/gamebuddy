#!/usr/bin/env node
/**
 * build-tavern-preset.mjs
 *
 * Generates the reviewed default companion's two Tavern artifacts from the ONE authored book.
 *
 *   assets/tavern/presets/default-companion/project.json       which artifacts exist, and the world's literal name
 *   assets/tavern/presets/default-companion/card-source.json   the authored card half (every spec field, no book)
 *   assets/tavern/presets/default-companion/worldbook.json     the authored book (the Host's own schema)
 *        ->  card.json                                          ST-importable card with `character_book` embedded
 *        ->  琥珀的星露谷农场世界书.json                          ST-importable flat world-info file
 *
 * Why a generator rather than two hand-written files: SillyTavern itself derives `character_book` from the world file
 * (`src/endpoints/characters.js:628-644`) and converts it back on import
 * (`public/scripts/world-info.js:5617-5674`). Two authored copies are therefore always a drift waiting to happen, and
 * this preset had already drifted (one entry said `constant: false` in the card and `constant: true` in the book).
 *
 * Usage (from the repository root):
 *   node host/scripts/build-tavern-preset.mjs                        # write both artifacts from the working tree
 *   node host/scripts/build-tavern-preset.mjs --committed            # write both from the committed assets
 *   node host/scripts/build-tavern-preset.mjs --check                # compare, exit 1 on drift, write nothing
 *   node host/scripts/build-tavern-preset.mjs --committed --check    # the drift gate a release runs
 *
 * `--committed` reads the AUTHORED files out of git (`git show HEAD:...`), because the assets directory's working tree is
 * routinely owned by a lane mid-edit while the shipped artifacts must reflect the committed review - the same convention
 * `compile-default-companion-preset.mjs --committed` uses.
 *
 * The builder is the product's own TypeScript (`host/src/tavern/preset-artifacts.ts`), compiled here by the repository's
 * installed compiler through `host/tsconfig.focus-persona-compile.json`, so the generator and the drift test cannot
 * disagree about the shape: there is no second implementation of the projection.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const presetDirectory = join(repositoryRoot, "assets", "tavern", "presets", "default-companion");
const compiledRoot = join(repositoryRoot, "host", ".tmp-persona-compile");
const fromCommitted = process.argv.includes("--committed");
const checkOnly = process.argv.includes("--check");

console.log("compiling the preset artifact builder (tsc -p host/tsconfig.focus-persona-compile.json)…");
execFileSync(
  process.execPath,
  [join(repositoryRoot, "host", "node_modules", "typescript", "bin", "tsc"), "-p", "host/tsconfig.focus-persona-compile.json"],
  { cwd: repositoryRoot, stdio: "inherit" },
);

const { buildPresetArtifacts, renderArtifact, validatePresetProject } = await import(
  pathToFileURL(join(compiledRoot, "tavern", "preset-artifacts.js")).href
);
const { validateWorldBook } = await import(pathToFileURL(join(compiledRoot, "worldbook.js")).href);

/** One authored preset file, from git when `--committed` asks for the reviewed bytes. */
function readAuthored(name) {
  if (!fromCommitted) return JSON.parse(readFileSync(join(presetDirectory, name), "utf8"));
  return JSON.parse(execFileSync("git", ["show", `HEAD:assets/tavern/presets/default-companion/${name}`], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }));
}

const project = validatePresetProject(readAuthored("project.json"));
const cardSource = readAuthored(project.cardSource);
const book = validateWorldBook(readAuthored(project.worldbookSource));
const artifacts = buildPresetArtifacts(project, cardSource, book);

const outputs = [
  { name: project.artifact, text: renderArtifact(artifacts.card) },
  { name: project.worldbookArtifact, text: renderArtifact(artifacts.worldbook) },
];

const source = fromCommitted ? `committed (HEAD ${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }).trim()})` : "worktree";
let drift = 0;
for (const output of outputs) {
  const path = join(presetDirectory, output.name);
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (current === output.text) {
    console.log(`tavern_preset_artifact_reproduced:${output.name}`);
    continue;
  }
  drift += 1;
  if (checkOnly) {
    console.error(`tavern_preset_artifact_stale:${output.name}`);
    continue;
  }
  writeFileSync(path, output.text, "utf8");
  console.log(`tavern_preset_artifact_written:${output.name}`);
}
console.log(
  `tavern_preset_artifacts: source=${source} · files examined ${outputs.length} · reproduced ${outputs.length - drift} · drifted ${drift}`,
);
if (checkOnly && drift > 0) {
  console.error(
    "the generated Tavern artifacts are stale; run `node host/scripts/build-tavern-preset.mjs` and commit the result",
  );
  process.exit(1);
}
