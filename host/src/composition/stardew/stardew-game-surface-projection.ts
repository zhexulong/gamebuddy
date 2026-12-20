import type {
  StardewGameSurfaceCapabilityView,
  StardewGameSurfaceWorldBindingReader,
  StardewGameSurfaceWorldBindingView,
} from "../../game-browser/game-surface-reader-types.js";
import type { HostGameLifecycleSnapshot } from "../../game-status/game-status.js";
import type { StardewWorldBindingResolver } from "../../games/stardew/stardew-owned-farmhand-game-world-binding-resolver.internal.js";

/**
 * Turns the measured lifecycle snapshot into the single redacted capability fact.
 * `unavailable` and non-current freshness are `not_measured`; only a measured zero carries `count: 0`.
 */
export function projectCapabilityView(
  lifecycle: HostGameLifecycleSnapshot | undefined,
): StardewGameSurfaceCapabilityView {
  if (lifecycle === undefined) return Object.freeze({ status: "not_measured", reason: "no_attached_runtime" });
  if (lifecycle.availability !== "available")
    return Object.freeze({ status: "not_measured", reason: "host_game_state_unavailable" });
  if (lifecycle.freshness !== "current")
    return Object.freeze({ status: "not_measured", reason: `host_game_state_${lifecycle.freshness}` });
  return Object.freeze({ status: "published", count: lifecycle.availableCapabilities.count });
}

/** Projects the active game session's durable binding without owning a second store or cache. */
export function createStardewGameSurfaceWorldBindingReader(
  resolver: StardewWorldBindingResolver,
  readActiveGameSessionId: () => string | undefined,
): StardewGameSurfaceWorldBindingReader {
  return Object.freeze({
    async readWorldBindingView(): Promise<StardewGameSurfaceWorldBindingView> {
      const gameSessionId = readActiveGameSessionId();
      if (gameSessionId === undefined) return Object.freeze({ status: "none" });
      try {
        const outcome = await resolver.resolveWorldBinding(gameSessionId);
        if (!outcome.ok) return Object.freeze({ status: "none" });
        return Object.freeze({ status: "bound", worldRef: outcome.binding.bindingRef });
      } catch {
        return Object.freeze({ status: "unavailable" });
      }
    },
  });
}
