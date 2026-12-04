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

/**
 * One ACCEPTED receipt that cleared a wild-litter tile with a player-fixture action, or null when it says nothing.
 *
 * <p>
 * The refusal shape above catches a run that is TOLD which action clears a twig; it cannot see the run that simply calls it. The
 * Mod names the subject itself - `type=Litter` on the removed object's evidence (`(O)294` is a Twig, `(O)322` Weeds) - so the
 * success shape is readable from the same receipt without guessing.
 * </p>
 */
export function litterClearedByPlayerFixture(detail, fixtureActions, actionId) {
  const text = typeof detail === "string" ? detail : "";
  if (!fixtureActions.has(String(actionId ?? ""))) return null;
  const kind = /\btype=([A-Za-z_]+)/u.exec(text)?.[1] ?? null;
  if (kind === null || kind !== "Litter") return null;
  const tile = /\btile=([0-9]+,[0-9]+)/u.exec(text)?.[1] ?? null;
  return Object.freeze({ litter: "twig", clearer: String(actionId), tile });
}

export function litterRouteCheck(receipts, fixtureActions) {
  const offenders = [];
  let examined = 0;
  for (const receipt of receipts) {
    examined += 1;
    const answered = litterAnsweredByPlayerFixture(receipt.detail, fixtureActions);
    if (answered !== null) {
      offenders.push(Object.freeze({ ...answered, actionId: receipt.actionId }));
      continue;
    }
    // THE SUCCESS SHAPE: the same defect, taken instead of offered.
    const cleared = litterClearedByPlayerFixture(receipt.detail, fixtureActions, receipt.actionId);
    if (cleared !== null) offenders.push(Object.freeze({ ...cleared, actionId: receipt.actionId, accepted: true }));
  }
  return Object.freeze({
    id: "natural_litter_is_never_answered_with_a_player_fixture_action",
    status: offenders.length === 0 ? "passed" : "failed",
    reading: `fixture actions ${String(fixtureActions.size)} · receipts examined ${String(examined)} · offenders ${String(offenders.length)}`,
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
