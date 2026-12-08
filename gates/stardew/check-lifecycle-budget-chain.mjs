// Gate: lifecycle_budget_chain/v1 — an outer wait must be longer than the stages it contains.
//
// THE DEFECT CLASS. A timeout is only correct RELATIVE to the waits it wraps: an outer budget shorter than the sum of its inner
// stages expires while the work is still inside it, and the operator sees a timeout on a stage that was progressing. Nothing in
// the tree caught that shape - the policy-literal gate asks WHO owns a number, never whether two numbers can both be true, and
// a comment cannot express an inequality.
//
// MEASURED 2026-12-08, and the reason this gate declares its relations instead of inferring them: `sleep` was suspected of
// inverting against `DEFAULT_DISPATCH_DEADLINE_MS = 30_000` because its Mod stage budget is `TimeoutSeconds = 120`. It does not:
// the Mod publishes `LifecycleWatchdogMs = 600_000` and `host/src/game-tools.ts` prefers that over the 30 s fallback. The
// suspicion came from comparing two numbers whose relation had never been traced, which is exactly what this gate replaces with
// a declared relation over the real producers.
//
// source-invariant: the values are read from the declarations named in `CHAINS`, never restated here; a relation is a property of
// the code, so a copy of the numbers would go stale in silence.
// source-expiry: delete a chain entry when its stages stop being nested (the parent no longer waits on the child), because then
// the inequality is no longer a fact about anything.
// red-proof: inject a lower `STARDEW_FARMHAND_JOIN_BASE_BUDGET_MS` and the gate reds `timing_chain_inverted` naming both
// sides - performed on the real tree at `90_000`, which produced
// `parent=90000 < STARDEW_FARMHAND_BRIDGE_CONNECT_BUDGET_MS=45000 + STARDEW_PLAYER_HOST_ROLE_LAUNCH_OPERATION_BUDGET_MS=60000=105000`
// and zero findings once restored. MEASURED 2026-12-08: `sleep` was suspected of inverting 30_000 against its Mod
// `TimeoutSeconds = 120` and does not, because `LifecycleWatchdogMs = 600_000` is preferred over the fallback - the suspicion
// compared two numbers whose relation had never been traced, which is what this gate replaces with a declared one.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const gateDeclaration = {
  id: "check-lifecycle-budget-chain",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

export const CHAINS = Object.freeze([
  {
    id: "farmhand_join_envelope",
    parent: {
      file: "host/src/stardew-production-lifecycle-coordinator.internal.ts",
      name: "STARDEW_FARMHAND_JOIN_BASE_BUDGET_MS",
    },
    children: [
      {
        file: "host/src/stardew-production-lifecycle-coordinator.internal.ts",
        name: "STARDEW_FARMHAND_BRIDGE_CONNECT_BUDGET_MS",
      },
      {
        file: "host/src/stardew-production-lifecycle-coordinator.internal.ts",
        name: "STARDEW_PLAYER_HOST_ROLE_LAUNCH_OPERATION_BUDGET_MS",
      },
    ],
  },
  {
    // The Host clamps a Mod-published watchdog to this ceiling. A ceiling BELOW the Mod's own budget would silently shorten
    // every action to a wait the Mod was never told about, and the Mod would report a stage as running while the Host had
    // already given up.
    id: "dispatch_ceiling_covers_watchdog",
    parent: { file: "host/src/game-tools.ts", name: "MAX_DISPATCH_DEADLINE_MS" },
    children: [
      { file: "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs", name: "LifecycleWatchdogMs" },
    ],
  },
  {
    // `CompanionStatus.cs` REFUSES a ttl above its own `MaximumTtlMs`, so a shorter Host copy would reject traffic the Mod
    // accepts - the same inversion one layer out.
    id: "companion_status_ttl_parity",
    parent: { file: "host/src/protocol.ts", name: "COMPANION_STATUS_MAX_TTL_MS" },
    children: [{ file: "integrations/stardew/CompanionStatus.cs", name: "MaximumTtlMs" }],
  },
]);

/** A declaration's integer value, from `NAME = 45_000` or `NAME: number = 45_000`. `null` when it cannot be read. */
export function declaredMs(source, name) {
  // COMMENTS ARE STRIPPED FIRST. A doc comment above a constant that quotes an older value - `// was 60_000, now 150_000` - is
  // the ordinary way this tree documents a change, and matching it would make the gate judge the prose instead of the code:
  // measured, `// X = 1` above `const X = 150000` read as 1.
  const code = withoutComments(source);
  // A TypeScript declaration may annotate the type before the `=`, so the reader allows exactly one `:`-led clause and nothing
  // else. Anything wider would match an unrelated `=` further down the line.
  const match = new RegExp(`\\b${name}\\s*(?::[^=\\n]*)?=\\s*([\\d_]+)\\b`, "u").exec(code);
  if (match === null) return null;
  return Number(match[1].replaceAll("_", ""));
}

/** Block comments removed, then every line truncated at its first `//`. A declaration always precedes its own trailing comment. */
function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
}

/**
 * Judge every declared chain. Pure: the caller supplies the reads, so a falsifier needs no files on disk.
 *
 * `null` from `declaredMs` is `chain_stage_unreadable`, never a pass: a relation whose sides cannot be read has not been checked,
 * and reporting it as satisfied is how a gate goes green while proving nothing.
 */
export function deriveChainVerdict({ chains = CHAINS, read }) {
  const findings = [];
  let checked = 0;
  for (const chain of chains) {
    const parent = declaredMs(read(chain.parent.file), chain.parent.name);
    if (parent === null) {
      findings.push({ code: "chain_stage_unreadable", detail: `${chain.id}:${chain.parent.name}` });
      continue;
    }
    const parts = [];
    let sum = 0;
    let unreadable = false;
    for (const child of chain.children) {
      const value = declaredMs(read(child.file), child.name);
      if (value === null) {
        findings.push({ code: "chain_stage_unreadable", detail: `${chain.id}:${child.name}` });
        unreadable = true;
        continue;
      }
      parts.push(`${child.name}=${String(value)}`);
      sum += value;
    }
    if (unreadable) continue;
    checked += 1;
    if (parent < sum)
      findings.push({
        code: "timing_chain_inverted",
        detail: `${chain.id}: parent=${String(parent)} < ${parts.join(" + ")}=${String(sum)}`,
      });
  }
  return { checked, findings };
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const main = () => {
  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, readFileSync(resolve(ROOT, file), "utf8"));
    return cache.get(file);
  };
  const { checked, findings } = deriveChainVerdict({ read });
  if (checked === 0) {
    process.stdout.write(
      "lifecycle budget chain: examined 0 relation(s) - no relation could be read, so nothing was judged\n",
    );
    for (const finding of findings) process.stdout.write(`  [${finding.code}] ${finding.detail}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`lifecycle budget chain: examined ${String(checked)} relation(s)\n`);
  for (const finding of findings) process.stdout.write(`  [${finding.code}] ${finding.detail}\n`);
  process.stdout.write(`${String(findings.length)} finding(s)\n`);
  if (findings.length > 0) process.exitCode = 1;
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
