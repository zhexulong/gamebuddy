#!/usr/bin/env node
/**
 * `node tools/preflight-live-run.mjs` — every reason a live run fails before it starts, in about a second.
 *
 * See `tools/lib/live-run-preflight.mjs` for why each check exists (each one cost a run during the 2026-10-19/20
 * session). Exits 1 with the FIRST failing code on stderr, so a launcher or a shell can refuse to start on it. Pass
 * `--runtime-root` and `--agent-dir` to also ask the provider, which no file tree can answer for.
 *
 * Three verdicts are printed, and the third is the one that cost four launches on 2026-11-13: `n/m` is
 * `not_measured` - the prerequisite was absent, nothing was measured, and the run is refused because an unmeasured
 * prerequisite is not a passing one.
 *
 * red-proof: fixture  a mods directory holding `GameBuddy/` and the stale `GameBuddy.Stardew/` alias beside it, the
 *                    2026-10-19 shape SMAPI answers by refusing the mod -> `FAIL  mods_path_exactly_one_gamebuddy
 *                    GameBuddy+GameBuddy.Stardew`; the same fixture with one folder prints
 *                    `ok    mods_path_exactly_one_gamebuddy        GameBuddy` and moves on to the next check.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { preflightLiveRun, probeProviderReadiness, providerReadinessRefusal } from "./lib/live-run-preflight.mjs";

const value = (name, fallback = null) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
};

const modsPath = value("--mods-path", process.env.GAMEBUDDY_STARDEW_MODS_DIR ?? null);
if (modsPath === null) {
  console.error("preflight_missing_argument:--mods-path");
  process.exit(2);
}
const fixtureRoot = value("--fixture-root", process.env.GAMEBUDDY_FIXTURE_ROOT ?? null);
const saveName = value("--save-name");
const action = value("--action");
const releaseDir = value("--release-dir", "integrations/stardew/bin/Release/net6.0");

/** Read-only count: a game already running is what makes the fixture lock ambiguous for the next launch. */
const runningGameProcesses = () => {
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "(Get-Process -Name StardewModdingAPI,Stardew* -ErrorAction SilentlyContinue | Measure-Object).Count",
      ],
      { encoding: "utf8", timeout: 8_000 },
    ).trim();
    return Number.parseInt(out, 10) || 0;
  } catch {
    return 0;
  }
};

const result = preflightLiveRun({
  modsPath,
  fixtureRoot,
  releaseDir,
  action,
  saveName,
  runningGameProcesses: runningGameProcesses(),
});
const VERDICT = { passed: "ok  ", blocked: "FAIL", not_measured: "n/m " };
for (const entry of result.checks) console.log(`${VERDICT[entry.status]}  ${entry.code.padEnd(38)} ${entry.detail}`);
if (result.checks.some((entry) => entry.status === "not_measured"))
  console.log("      n/m = not_measured: the prerequisite was absent, so nothing was measured - never a pass");
if (fixtureRoot !== null && existsSync(fixtureRoot)) {
  const listing = readdirSync(fixtureRoot).slice(0, 12);
  console.log(`      fixture root: ${listing.join(", ")}`);
}
if (!result.ok) {
  const failure = result.firstFailure;
  if (failure.status === "not_measured") {
    // Same refusal shape as a failed check, with the check's own condition named beside it and the routes an
    // operator can take. Nothing starts until this reads `preflight_ok`.
    console.error(`\npreflight_not_measured:${failure.code}:${failure.condition}`);
    for (const route of failure.route ?? []) console.error(`  operator route: ${route}`);
  } else console.error(`\npreflight_failed:${failure.code}`);
  process.exit(1);
}
// The provider is the one thing a file tree cannot answer for, so it is asked only when the caller names the two
// directories the runtime reads: the root (its model profile) and the identity's agent dir (its catalog and
// credential). The live runner asks the same probe, so a dead provider is one name in both places.
const runtimeRoot = value("--runtime-root", process.env.GAMEBUDDY_RUNTIME_ROOT ?? null);
const agentDir = value("--agent-dir");
if (runtimeRoot !== null && agentDir !== null) {
  const readiness = await probeProviderReadiness({ runtimeRoot, agentDir });
  console.log(`${readiness.ok ? "ok  " : "FAIL"}  ${"provider_readiness".padEnd(38)} ${JSON.stringify(readiness)}`);
  if (!readiness.ok) {
    console.error(`\n${providerReadinessRefusal(readiness)}`);
    process.exit(1);
  }
} else console.log("      provider readiness: not asked (pass --runtime-root and --agent-dir)");
console.log("\npreflight_ok");
