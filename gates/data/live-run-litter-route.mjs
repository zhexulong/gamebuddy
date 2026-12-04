import { readFileSync } from "node:fs";

// A NATURAL-LITTER TILE IS NOT A PLAYER FIXTURE. `remove_placed_item` names what a PLAYER put down: a placed object, a fence,
// a piece of furniture. A wild twig is none of those, and a run that answers one with the other makes the caller guess a
// name that does not exist for it. Measured 2026-12-04 (`multiplayer-loop-13221e7b`, 602 s):
//
//   sweep_scythe rejected sweep_target_not_scythe_work:twig
//     blocker_occupant=twig@65,28;clears_with=remove_placed_item;blocked_by=terrain:twig
//
// The population is the SURFACE's own families, not a list here: `action-surface.v1.json` declares each action's target
// family, so "is this a worldObjectTargets action" is read from the producer rather than restated.
const SURFACE_PATH = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const PLAYER_FIXTURE_FAMILY = "worldObjectTargets";
const NATURAL_LITTER = Object.freeze(["twig", "weed", "stone"]);

export function playerFixtureActions(surfacePath = SURFACE_PATH) {
  const surface = JSON.parse(readFileSync(surfacePath, "utf8"));
  const actions = Array.isArray(surface.actions) ? surface.actions : Object.values(surface.actions ?? {});
  return new Set(
    actions
      .filter((action) => String(action.targetFamily ?? action.target_family ?? "") === PLAYER_FIXTURE_FAMILY)
      .map((action) => String(action.actionId ?? action.id ?? ""))
      .filter((id) => id.length > 0),
  );
}

/** One refusal that answers a natural-litter tile with a player-fixture action, or null when the receipt says nothing. */
export function litterAnsweredByPlayerFixture(detail, fixtureActions) {
  const text = typeof detail === "string" ? detail : "";
  const litter = /\bblocker_occupant=([a-z_0-9]+)@/u.exec(text)?.[1] ?? null;
  const clearer = /\bclears_with=([a-z_0-9]+)/u.exec(text)?.[1] ?? null;
  if (litter === null || clearer === null) return null;
  if (!NATURAL_LITTER.includes(litter)) return null;
  if (!fixtureActions.has(clearer)) return null;
  return Object.freeze({ litter, clearer });
}

export function litterRouteCheck(refusals, fixtureActions) {
  const offenders = [];
  for (const refusal of refusals) {
    const answered = litterAnsweredByPlayerFixture(refusal.detail, fixtureActions);
    if (answered !== null) offenders.push(Object.freeze({ ...answered, actionId: refusal.actionId }));
  }
  return Object.freeze({
    id: "natural_litter_is_never_answered_with_a_player_fixture_action",
    status: offenders.length === 0 ? "passed" : "failed",
    reading: `fixture actions ${String(fixtureActions.size)} · refusals examined ${String(refusals.length)} · offenders ${String(offenders.length)}`,
    detail:
      offenders.length === 0
        ? "no natural-litter tile was answered with a worldObjectTargets action"
        : offenders
            .slice(0, 3)
            .map((entry) => `${entry.actionId} answered ${entry.litter} with ${entry.clearer}`)
            .join("; "),
    ...(offenders.length === 0 ? {} : { offenders: Object.freeze(offenders.slice(0, 10)) }),
  });
}
