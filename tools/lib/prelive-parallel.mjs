import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runGateDefaults } from "./gate-default-runs.mjs";
import { READ_ONLY_L0 } from "../prelive-rungs.mjs";
import { containedChildEnvironment } from "./crash-report-containment.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
function execute(gate) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [gate],
      { cwd: root, env: containedChildEnvironment(), encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) =>
        resolve({ status: error ? error.code : 0, stdout, stderr: stderr || error?.message || "" }),
    );
  });
}
export async function collectGateRuns({ gates, concurrency = 4, run = execute, groups = READ_ONLY_L0 }) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || !gates.length) throw new Error("invalid_gate_batch");
  const results = new Map();
  const timed = async (gate) => {
    const start = Date.now();
    const result = await run(gate);
    return { ...result, ms: Date.now() - start };
  };
  for (let i = 0; i < gates.length; ) {
    const group = groups.find((set) => set.includes(gates[i]));
    if (!group) {
      const gate = gates[i++];
      results.set(gate, await timed(gate));
      continue;
    }
    const paths = new Set();
    while (i < gates.length && group.includes(gates[i])) paths.add(gates[i++]);
    const finished = await runGateDefaults({ paths: [...paths], concurrency, run: timed });
    for (const [gate, result] of finished) results.set(gate, result);
  }
  return results;
}
