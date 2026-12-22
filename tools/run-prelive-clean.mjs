import { spawnSync } from "node:child_process";

const steps = [["host/scripts/build-test-artifact.mjs"], ["tools/prelive.mjs", "--no-game"]];

for (const args of steps) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.error !== undefined) {
    process.stderr.write(`${result.error.message}\n`);
    process.exit(2);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
