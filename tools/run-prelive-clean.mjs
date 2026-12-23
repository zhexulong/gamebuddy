import { spawnSync } from "node:child_process";

const steps = [
  [process.execPath, ["scripts/build-test-artifact.mjs"], "host", "host_test_artifact"],
  [process.execPath, ["host/scripts/build-windows-stale-lock-reclaimer.mjs"], ".", "stale_lock_reclaimer"],
  [
    "dotnet",
    [
      "build",
      "integrations/stardew/tests/actiondevelopmentactionsurfaceexport/actiondevelopmentactionsurfaceexport.csproj",
      "-c",
      "Release",
      "--nologo",
      "--disable-build-servers",
      "-p:UseSharedCompilation=false",
    ],
    ".",
    "action_surface_export",
  ],
  [process.execPath, ["tools/prelive.mjs", "--no-game"], ".", "prelive"],
];

for (const [command, args, cwd, label] of steps) {
  const outcome = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (outcome.error !== undefined) {
    process.stderr.write(`clean_prepare_failed:${label}:${outcome.error.message}\n`);
    process.exit(2);
  }
  if (outcome.status !== 0) {
    process.stderr.write(`clean_prepare_failed:${label}:exit=${outcome.status ?? 1}\n`);
    process.exit(outcome.status ?? 1);
  }
}
