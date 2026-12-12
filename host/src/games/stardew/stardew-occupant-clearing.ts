/**
 * WHICH PUBLISHED ACTION CLEARS WHICH OCCUPANT: one declaration, read by the plan compiler and by the refusal table.
 *
 * <p>
 * THE MOD ALREADY DECLARES THIS RELATION ONCE, in each action's own clearing declaration
 * (`integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`: `Clears`), and the wire does not publish it:
 * `ActionRegistrationDescriptor` carries arguments, output facts, resource claims, approach and target family, and no
 * clearing declaration. So the relation reaches this side only as the live `clears_with=` one refusal carries - one answer
 * about one tile, at the one moment a call has already been refused. The plan compiler needs the same relation BEFORE a
 * call is written, and it has no refusal to read it from, so it is declared here and both readers name it:
 * </p>
 * <ul>
 * <li>`stardew-action-remedy.ts` answers `sweep_target_not_scythe_work:<occupant>` with it (the action that DOES clear
 * the occupant, never a list of clearing verbs);</li>
 * <li>`body-program-script-reads.ts` states it once in the empty-plan hint, so a plan that iterates a rectangle reads each
 * tile's step off that tile's own `occupantKind`.</li>
 * </ul>
 *
 * <p>
 * MEASURED (`multiplayer-loop-1d1b05d0`): she passed `twig` to `sweep_scythe` and was refused four times in a row, every
 * answer naming `remove_placed_item` as the clearer and then a parenthetical list of the other four clearing verbs - which
 * a twig is not in. The relation was stated as prose inside one refusal, in the one place where a list of verbs contradicts
 * the answer beside it.
 * </p>
 *
 * <p>
 * EVERY WORD HERE IS THE MOD'S, not this file's invention: the occupant words are the ones `TileOccupantKind` publishes
 * for a tile, and every action id is one the surface publishes as a plan step. `stardew-occupant-clearing.test.ts` holds
 * both to their declarations, so a renamed action or a dropped occupant word fails by name instead of leaving a sentence
 * that points at nothing.
 * </p>
 */

/** One occupant word, and the published actions whose own clearing declaration names it. */
export type OccupantClearing = Readonly<{ occupant: string; actions: readonly string[] }>;

/**
 * The relation, in the order a reader meets the tiles: the five verbs a plan strip uses first, then the tree phases, the
 * crop, and the resource clumps.
 *
 * <p>
 * THE ORDER IS READ, not decorative: `occupantClearingPairs` takes the first occupant of each action, so the five verbs
 * the plan surface teaches are the five a short sentence can afford to show.
 * </p>
 */
export const OCCUPANT_CLEARING_ACTIONS: readonly OccupantClearing[] = Object.freeze([
  Object.freeze({ occupant: "twig", actions: Object.freeze(["remove_placed_item"]) }),
  Object.freeze({ occupant: "weed", actions: Object.freeze(["cut_weeds"]) }),
  Object.freeze({ occupant: "grass", actions: Object.freeze(["cut_grass"]) }),
  Object.freeze({ occupant: "stone", actions: Object.freeze(["break_rock"]) }),
  Object.freeze({ occupant: "tree", actions: Object.freeze(["chop_tree"]) }),
  Object.freeze({ occupant: "tree_sapling", actions: Object.freeze(["chop_tree"]) }),
  Object.freeze({ occupant: "tree_stump", actions: Object.freeze(["chop_tree"]) }),
  Object.freeze({ occupant: "crop", actions: Object.freeze(["harvest_crop"]) }),
  Object.freeze({ occupant: "stump", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "hollow_log", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "meteorite", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "boulder", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "quarry_boulder", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "mine_rock_1", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "mine_rock_2", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "mine_rock_3", actions: Object.freeze(["break_resource_clump"]) }),
  Object.freeze({ occupant: "mine_rock_4", actions: Object.freeze(["break_resource_clump"]) }),
]);

const CLEARING_BY_OCCUPANT: ReadonlyMap<string, readonly string[]> = new Map(
  OCCUPANT_CLEARING_ACTIONS.map((entry) => [entry.occupant, entry.actions] as const),
);

/**
 * The published actions that clear one occupant word, or an empty list when nothing published clears it.
 *
 * Empty is an ANSWER here rather than a gap: the Mod declares the words nothing opens (`TileOccupantKind.Unclearable`,
 * with the reason it keeps them standing), and a reader told "no step clears a bush" can stop asking that tile instead of
 * re-reading it.
 */
export function clearingActionsOf(occupant: string): readonly string[] {
  return CLEARING_BY_OCCUPANT.get(occupant) ?? [];
}

/**
 * One worked pair per action, in the declaration's order: `twig -> remove_placed_item, weed -> cut_weeds, ...`.
 *
 * <p>
 * BOUNDED BY THE DECLARATION, NOT BY A NUMBER: the tree phases and the resource clumps share three actions, so listing
 * every occupant would spend a sentence on `tree_sapling` and `mine_rock_2` while the reader is deciding which verb to
 * write. One occupant per action states the relation and keeps the sentence inside an answer's slice.
 * </p>
 */
export function occupantClearingPairs(): string {
  const seen = new Set<string>();
  const pairs: string[] = [];
  for (const entry of OCCUPANT_CLEARING_ACTIONS)
    for (const action of entry.actions) {
      if (seen.has(action)) continue;
      seen.add(action);
      pairs.push(`${entry.occupant} -> ${action}`);
    }
  return pairs.join(", ");
}
