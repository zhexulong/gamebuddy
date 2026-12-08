/**
 * `pnpm mutate:core` - the mutation experiment over `integrations/stardew/src/Core/BuildingContact.cs`.
 *
 * WHY A RUNNER RATHER THAN A BARE `dotnet-stryker` SCRIPT. `dotnet-stryker` resolves `stryker-config.json` from the
 * CURRENT DIRECTORY and needs the .NET tool installed; a script that just shells out would fail with whatever the tool
 * prints, which is how the first two attempts at this experiment were read as "an environment problem". This runner:
 *
 *   * runs from `integrations/stardew`, so the config is found without a `cd` in the script;
 *   * refuses with exit 2 and a named reason when the tool is absent, instead of reporting a green nothing;
 *   * passes the tool's own exit code through, so a broken run is red here too;
 *   * prints the two numbers the experiment exists for - the score and the survivors - so a reader does not have to open
 *     `StrykerOutput/`.
 *
 * WHAT IT MEASURES. `BuildingContact.cs` is the Core type that decides where an actor touches a building: the door ring,
 * the dilated footprint ring, and the footprint bounds. It is engine-free, so the whole file is reachable from
 * `BuildingContactTests` without a game. The measured score at the time of writing is in the plan's delivery record.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const PROJECT = join(REPO, "integrations", "stardew");
const CONFIG = join(PROJECT, "stryker-config.json");

if (!existsSync(CONFIG)) {
  process.stderr.write(`mutate:core: no stryker-config.json at ${CONFIG}\n`);
  process.exit(2);
}

// A `.cmd` shim on Windows needs `shell: true`, and Node then warns (DEP0190) if the arguments arrive as an ARRAY: they
// are not escaped before reaching the shell. Spelling the command as one string removes the array and the warning while
// keeping the shim runnable - a tool probe that prints a deprecation warning on every CI run trains readers to ignore it.
const probe = spawnSync("dotnet tool list --global", { encoding: "utf8", shell: true });
const installed = `${probe.stdout ?? ""}${probe.stderr ?? ""}`.includes("dotnet-stryker");
if (!installed) {
  process.stderr.write(
    "mutate:core: not measured - the `dotnet-stryker` global tool is absent.\n" +
      "  install it with: dotnet tool install --global dotnet-stryker\n" +
      "  a mutation experiment that cannot run reports `not measured`, never a score.\n",
  );
  process.exit(2);
}

const run = spawnSync("dotnet-stryker", { cwd: PROJECT, encoding: "utf8", shell: true, stdio: "inherit" });
if (run.status !== 0) {
  process.stderr.write(`mutate:core: the experiment failed with exit ${String(run.status)}\n`);
  process.exit(run.status ?? 1);
}

/** The newest report Stryker wrote, so the numbers are read from the artifact rather than from the console. */
function newestReport() {
  const root = join(PROJECT, "StrykerOutput");
  if (!existsSync(root)) return null;
  const runs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of runs.reverse()) {
    const path = join(root, name, "reports", "stryker-building-contact.json");
    if (existsSync(path)) return path;
  }
  return null;
}

const report = newestReport();
if (report === null) {
  process.stderr.write("mutate:core: the run produced no JSON report, so no score can be claimed\n");
  process.exit(1);
}

const parsed = JSON.parse(readFileSync(report, "utf8"));
const entry = Object.entries(parsed.files).find(([file]) => file.endsWith("BuildingContact.cs"));
if (entry === undefined) {
  process.stderr.write("mutate:core: the report names no BuildingContact.cs mutant\n");
  process.exit(1);
}
const mutants = entry[1].mutants;
const count = (status) => mutants.filter((mutant) => mutant.status === status).length;
const executed = mutants.length - count("Ignored");
const detected = count("Killed") + count("Timeout");
process.stdout.write(
  `mutate:core: ${String(mutants.length)} mutants · executed ${String(executed)} · killed ${String(count("Killed"))} · ` +
    `timeout ${String(count("Timeout"))} · survived ${String(count("Survived"))} · ` +
    `no coverage ${String(count("NoCoverage"))} · ignored ${String(count("Ignored"))} · ` +
    `score ${((detected / Math.max(executed, 1)) * 100).toFixed(2)}%\n`,
);
for (const mutant of mutants.filter(
  (candidate) => candidate.status === "Survived" || candidate.status === "NoCoverage",
))
  process.stdout.write(
    `  ${mutant.status} line ${String(mutant.location?.start?.line)} ${mutant.mutatorName}: ` +
      `${String(mutant.replacement).slice(0, 80)}\n`,
  );
