/**
 * THE KERNEL'S ACTION-POLICY QUESTIONS, AND WHERE THE GAME'S ANSWERS ARRIVE.
 *
 * <p>
 * The Host kernel asks three kinds of question that only a game can answer: which of its actions this build can
 * actually mount (`visibleActionsFromCatalogue`), which of them are EXPRESSION rather than work
 * (`isExpressionOnlyAction`), and whether a plan-builder surface should keep a flat tool for one
 * (`keepsOwnToolOnPlanSurface`). Those answers used to be imports of `extensions/stardew/tools/action-registry.ts`, which
 * is the seam `check-host-game-physical-seam` and the depcruise `generic-non-composition-must-not-import-games` rule
 * exist to stop: the kernel compiled only for as long as exactly one game existed, and a second game would have had
 * to edit it.
 * </p>
 *
 * <p>
 * So the kernel owns the QUESTIONS and the game supplies the ANSWERS as one `ActionPolicyCatalogue` value. The
 * catalogue is installed once, explicitly, by the composition root - the one layer ADR-0007 allows to know both sides
 * - and never by a game module importing itself into this file's slot: an import-time registration makes the kernel's
 * behaviour depend on which modules happened to load first, and the answer to "is the game composed?" would be a
 * timing. Until the composition installs it, `actionPolicyCatalogue()` throws
 * `action_policy_catalogue_not_installed`, so an unfilled slot is a named failure instead of an empty catalogue that
 * quietly hides every action from the model.
 * </p>
 */

/** What the player's own policy refuses, in the game's vocabulary of action ids and families. */
export type ActionPolicy = Readonly<{
  policyVersion: 1;
  deniedActions: readonly string[];
  deniedFamilies: readonly string[];
}>;

export const DEFAULT_ACTION_POLICY: ActionPolicy = Object.freeze({
  policyVersion: 1,
  deniedActions: Object.freeze([]),
  deniedFamilies: Object.freeze([]),
});

/**
 * Why this action may be OFFERED to the Agent while its own lifecycle carries no proof, and what retires the offer.
 *
 * It is a field on the action's own declaration rather than a row in a Host-wide table, so a reader of the declaration
 * reads the reason there: the visibility decision admits an action with no proof of its own ONLY when its adapter
 * carries this.
 */
export type ExperimentalVisibilityDeclaration = Readonly<{
  /** What the descriptor promises and what the live record does not, in the action's own terms. */
  reason: string;
  /** The fact that makes this declaration dead. It is a real expiry: `live_verified` is re-derived from recorded runs. */
  deleteWhen: string;
}>;

/** A Host-local concrete adapter: what THIS build can mount, with the facts the visibility decision reads. */
export type CataloguedActionAdapter = Readonly<{
  actionId: string;
  label: string;
  description: string;
  targetKinds: readonly string[];
  requiredCapability: string;
  /** Identity versions understood by this concrete Host adapter. */
  supportedIdentityVersions: readonly number[];
  /** See `ExperimentalVisibilityDeclaration`; absent on every action offered on its own proof. */
  declaredExperimental?: ExperimentalVisibilityDeclaration;
}>;

/**
 * The registration facts the visibility decision reads. The game owns every value: this is the shape, not a
 * vocabulary - `lifecycle` is a string here precisely because the lifecycle names are the game's.
 */
export type CataloguedActionRegistration = Readonly<{
  actionId: string;
  familyId: string;
  identityVersion: number;
  lifecycle: string;
  kind: string;
  descriptor?: unknown;
}>;

/**
 * One game's answers to the kernel's action-policy questions.
 *
 * Every member is a fact the game's own declaration already states, and every member is read by a named kernel
 * question - there is no member here a caller may ignore, and no kernel file restates one.
 */
export type ActionPolicyCatalogue<TAdapter extends CataloguedActionAdapter = CataloguedActionAdapter> = Readonly<{
  /** Every concrete adapter this build mounts. */
  adapters: readonly TAdapter[];
  /** The lifecycle values whose own proof admits an action without an experimental declaration. */
  admittingLifecycles: readonly string[];
  /** The action ids the game declares EXPRESSION rather than a unit of work. */
  expressionOnlyActionIds: readonly string[];
  /** The tool name each action is mounted under. */
  toolNames: Readonly<Record<string, string>>;
  /**
   * Whether this action's own published declaration carries everything the Host mounts for it, or its mount does not
   * read the declaration at all. `false` closes the visibility door.
   */
  describesItsMount(registration: CataloguedActionRegistration): boolean;
  /** Tool names that request a silent end of the turn; never opens the expression gate after their own result. */
  silentEndingToolNames?: readonly string[];
}>;

type InstalledActionPolicyCatalogue = Readonly<{
  catalogue: ActionPolicyCatalogue;
  expressionOnlyActionIds: ReadonlySet<string>;
  expressionOnlyToolNames: ReadonlySet<string>;
  silentEndingToolNames: ReadonlySet<string>;
}>;

let installed: InstalledActionPolicyCatalogue | undefined;

/**
 * Fill the kernel's action-policy slot with one game's answers.
 *
 * <p>
 * Called by the composition root, once, before any kernel question is asked. It is idempotent so a second composition
 * over the same tree is a re-setting rather than a second authority: the last catalogue installed is the one every
 * question below reads, and its derived sets are rebuilt with it.
 * </p>
 */
export function installActionPolicyCatalogue(catalogue: ActionPolicyCatalogue): void {
  installed = Object.freeze({
    catalogue,
    expressionOnlyActionIds: new Set(catalogue.expressionOnlyActionIds),
    expressionOnlyToolNames: new Set(
      catalogue.expressionOnlyActionIds.flatMap((actionId) => {
        const toolName = catalogue.toolNames[actionId];
        return toolName === undefined ? [] : [toolName];
      }),
    ),
    silentEndingToolNames: new Set(catalogue.silentEndingToolNames ?? []),
  });
}

/** The installed catalogue. Throws when the composition has not filled the slot: an absent game is not an empty one. */
export function actionPolicyCatalogue(): ActionPolicyCatalogue {
  if (installed === undefined) throw new Error("action_policy_catalogue_not_installed");
  return installed.catalogue;
}

function installedCatalogue(): InstalledActionPolicyCatalogue {
  if (installed === undefined) throw new Error("action_policy_catalogue_not_installed");
  return installed;
}

/** The one way the mount and the turn gate ask whether an action is expression rather than a unit of work. */
export function isExpressionOnlyAction(actionId: string | null | undefined): boolean {
  return actionId !== null && actionId !== undefined && installedCatalogue().expressionOnlyActionIds.has(actionId);
}

/** Whether this tool name requests a silent end of the turn, as declared by the composed game's catalogue. */
export function isSilentEndingToolName(toolName: string): boolean {
  return installedCatalogue().silentEndingToolNames.has(toolName);
}

/**
 * A READ-ONLY VIEW of the installed catalogue's expression tool names.
 *
 * <p>
 * The turn boundary sees Pi's `tool_execution_end` (a tool NAME) and the game's declaration speaks action ids, so the
 * two spellings meet here. It is a view rather than a copy because the names are the game's and arrive with the
 * catalogue: a copy taken at module load would capture whichever catalogue happened to be installed then - none, in a
 * process that has not composed its game yet.
 * </p>
 */
class InstalledExpressionToolNames implements ReadonlySet<string> {
  get size(): number {
    return installedCatalogue().expressionOnlyToolNames.size;
  }

  has(toolName: string): boolean {
    return installedCatalogue().expressionOnlyToolNames.has(toolName);
  }

  entries() {
    return installedCatalogue().expressionOnlyToolNames.entries();
  }

  keys() {
    return installedCatalogue().expressionOnlyToolNames.keys();
  }

  values() {
    return installedCatalogue().expressionOnlyToolNames.values();
  }

  forEach(callback: (value: string, value2: string, set: ReadonlySet<string>) => void, thisArg?: unknown): void {
    installedCatalogue().expressionOnlyToolNames.forEach(callback, thisArg);
  }

  [Symbol.iterator]() {
    return installedCatalogue().expressionOnlyToolNames[Symbol.iterator]();
  }
}

/** The installed catalogue's expression tool names, as a live view. */
export function installedExpressionOnlyToolNames(): ReadonlySet<string> {
  return EXPRESSION_ONLY_TOOL_NAME_VIEW;
}

const EXPRESSION_ONLY_TOOL_NAME_VIEW: ReadonlySet<string> = new InstalledExpressionToolNames();
