/**
 * WHICH PUBLISHED ACTION CLEARS WHICH OCCUPANT: one contract, read by the plan compiler and by the refusal table.
 *
 * <p>
 * THE MOD DECLARES THE RELATION ONCE, in each action's own clearing declaration
 * (`integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`: `Clears`), and the generated action-surface
 * contract carries it as `clears` on each action. This module derives the occupant -> action map from that contract at
 * load and has no hand-written table of its own: an action that gains, loses or changes a clearing declaration changes
 * this relation when the artifact is regenerated, and a contract that cannot be read fails closed by name.
 * </p>
 * <ul>
 * <li>`stardew-action-remedy.ts` answers `sweep_target_not_scythe_work:<occupant>` with it (the action that DOES clear
 * the occupant, never a list of clearing verbs);</li>
 * <li>`body-program-script-reads.ts` states it once in the empty-plan hint, so a plan that iterates a rectangle reads each
 * tile's step off that tile's own `occupantKind`.</li>
 * </ul>
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** One occupant word, and the published actions whose own clearing declaration names it. */
export type OccupantClearing = Readonly<{ occupant: string; actions: readonly string[] }>;

type SurfaceActionWithClearing = Readonly<{ actionId: string; clears?: readonly string[] }>;

const ACTION_SURFACE_CONTRACT = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";

/**
 * The action-surface contract path from the module's own published layout.
 *
 * Two layouts hold the module: the repository tree (host/src|dist|dist-test/extensions/stardew -> four levels below the
 * contract) and an installed generation (generation/extensions/stardew -> two levels below the generation's bundled copy).
 * The installed layout was missing until rc.86: the packaged Host exited before serving because a repository path
 * does not exist outside a checkout, so both layouts are candidates and the generation stages the contract
 * (`production-artifact.mjs`).
 */
export function resolveActionSurfaceContractPath(moduleUrl: string): string {
  const candidates = [
    fileURLToPath(new URL(`../../../../${ACTION_SURFACE_CONTRACT}`, moduleUrl)),
    fileURLToPath(new URL(`../../${ACTION_SURFACE_CONTRACT}`, moduleUrl)),
    resolve(process.cwd(), ACTION_SURFACE_CONTRACT),
    resolve(process.cwd(), `../${ACTION_SURFACE_CONTRACT}`),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  throw new Error("stardew_occupant_clearing_contract_unreadable:action-surface.v1.json");
}

function actionSurfaceContractPath(): string {
  return resolveActionSurfaceContractPath(import.meta.url);
}

/**
 * The occupant -> action relation of one action-surface contract, in the contract's own action order.
 *
 * <p>
 * Pure over the parsed actions so a synthetic contract can be driven directly: an occupant word the contract names for
 * an action is answered by that action, and a word no action declares answers empty rather than inventing a step.
 * </p>
 */
export function occupantClearingFromSurface(
  actions: readonly SurfaceActionWithClearing[],
): readonly OccupantClearing[] {
  const byOccupant = new Map<string, string[]>();
  for (const action of actions) {
    for (const occupant of action.clears ?? []) {
      const existing = byOccupant.get(occupant);
      if (existing === undefined) byOccupant.set(occupant, [action.actionId]);
      else if (!existing.includes(action.actionId)) existing.push(action.actionId);
    }
  }
  return Object.freeze(
    [...byOccupant].map(([occupant, occupantActions]) =>
      Object.freeze({ occupant, actions: Object.freeze(occupantActions) }),
    ),
  );
}

function loadOccupantClearing(): readonly OccupantClearing[] {
  const parsed = JSON.parse(readFileSync(actionSurfaceContractPath(), "utf8")) as {
    schema?: unknown;
    actions?: unknown;
  };
  if (parsed?.schema !== "gamebuddy-action-descriptors/v1" || !Array.isArray(parsed.actions))
    throw new Error("stardew_occupant_clearing_contract_invalid_shape:action-surface.v1.json");
  return occupantClearingFromSurface(parsed.actions as readonly SurfaceActionWithClearing[]);
}

/**
 * The relation, derived from the generated contract: the action-surface artifact is the one declaration.
 */
export const OCCUPANT_CLEARING_ACTIONS: readonly OccupantClearing[] = loadOccupantClearing();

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
 * One worked pair per action, in the contract's order: `crop -> harvest_crop, twig -> remove_placed_item, ...`.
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
