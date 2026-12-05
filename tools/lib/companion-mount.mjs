import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The tools a Game surface must be offered for the companion to batch work at all.
 *
 * <p>
 * ONLY THE TWO THAT COMPOSE A PLAN. `stardew_action_program_status`, `..._events` and `..._stop` are the materializer's
 * `programReaderToolNames` — revealed AFTER the first submission, because they answer only for a program a submission
 * recorded — and the manifest is written before that, so demanding them here fails every healthy run. Measured
 * 2026-12-05 (round 24): the run stopped on `plan_family_missing:stardew_action_program_status` while `plan_work` and
 * `plan_shape` were both mounted. That is the gate being wrong, not the Host.
 * </p>
 */
export const BODY_PROGRAM_TOOLS = Object.freeze(["stardew_plan_work", "stardew_plan_shape"]);

/**
 * What the companion was actually OFFERED on the Game surface, from the Host's own manifest.
 *
 * <p>
 * MEASURED 2026-12-05 (runs `36da8f64` through `d8a6f062`): every game-session manifest listed 23 tools and not one of
 * them was `stardew_plan_work`. The save's journal named `clear_tree_sapling`, which `56efa7f38` had merged into
 * `chop_tree`, so the journal opened as `Corrupt`, the Host declined to mount the body-program surface, and the companion
 * could only observe and emote for two days while the harness reported "she chose not to plan". The mount decision is
 * therefore a reading the harness must publish, not an inference about her willingness.
 * </p>
 */
export function readGameSurfaceMount(runRoot) {
  const sessions = [];
  const contexts = safeEntries(join(runRoot, "runtime-root", "contexts"));
  for (const context of contexts) {
    for (const session of safeEntries(join(context.path, "surface-sessions"))) {
      if (!/^game-/u.test(session.name)) continue;
      const manifestPath = join(session.path, "companion-run-manifest.json");
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        const mounted = Array.isArray(manifest.mountedTools) ? manifest.mountedTools.map(String) : null;
        if (mounted === null) continue;
        sessions.push({ manifestPath, mounted });
      } catch {}
    }
  }
  if (sessions.length === 0)
    return Object.freeze({
      state: "not_measured",
      reason: "no_game_surface_manifest",
      sessions: 0,
      missing: [],
    });
  // The LAST session is the one that ran: an earlier one is the previous day's, and what it was offered does not describe
  // this one. Ordered by path so the reading does not depend on directory enumeration order.
  const latest = sessions.sort((left, right) => left.manifestPath.localeCompare(right.manifestPath)).at(-1);
  const missing = BODY_PROGRAM_TOOLS.filter((tool) => !latest.mounted.includes(tool));
  return Object.freeze({
    state: missing.length === 0 ? "mounted" : "unmounted",
    reason: missing.length === 0 ? "plan_family_offered" : "plan_family_missing",
    sessions: sessions.length,
    missing,
    manifestPath: latest.manifestPath,
  });
}

function safeEntries(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: join(directory, entry.name) }));
  } catch {
    return [];
  }
}

/**
 * Turn the mount reading into the run's own verdict.
 *
 * <p>
 * A Game surface that was never offered the plan family cannot be graded on whether the companion planned: measured
 * 2026-12-05 (runs `36da8f64` through `d8a6f062`) the Host mounted 23 tools with no `stardew_plan_work` in them and the
 * harness spent two days reading that as her choice. A missing manifest is `not_measured` and never a failure - the
 * session may simply not have opened yet - so only a manifest that positively lacks the family stops the run.
 * </p>
 */
export function enforceBodyProgramMount({ traceDir, at, timeline }) {
  const mount = readGameSurfaceMount(join(traceDir, ".."));
  const trace = (payload) => timeline({ atMs: at(), type: "body_program_mount", payload });
  trace({ ...mount });
  if (mount.state !== "unmounted") return mount;
  throw new Error(`body_program_mount_failed:${mount.reason}:${mount.missing.join(",")}`);
}
