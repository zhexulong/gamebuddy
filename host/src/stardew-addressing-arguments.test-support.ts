/**
 * WHICH ROW PROPERTY AN ACTION'S ADDRESSING ARGUMENT NAMES, AND THE FAMILY THAT ACTION SAYS SUPPLIES IT.
 *
 * <p>
 * TWO QUESTIONS, and only these two:
 * </p>
 * <ul>
 *   <li><b>What property does one argument name?</b> {@link addressingRowProperty} answers
 *       `"expectedPlayerId"` -> `"playerId"`: an `expected*Id` argument addresses the row property of the same name
 *       minus the prefix. An argument is an ADDRESS when it is a `string` ending in `Id` with no `enum` - a closed
 *       vocabulary is a value the model may choose from the surface, while an identifier can only be copied out of
 *       an observation.</li>
 *   <li><b>Which actions declare that property, and which family does each of them say supplies it?</b>
 *       {@link addressingDeclarations} folds the generated `action-surface.v1.json` into exactly that: row property ->
 *       the declarations that name it, each carrying its own action, its own argument spelling and the `targetFamily`
 *       that action declares (`null` when it declares none).</li>
 * </ul>
 *
 * <p>
 * THE ONE QUESTION IT CANNOT ANSWER, deliberately: whether any published family ACTUALLY carries the property, what
 * shape that family's row has, and what an observation budget does to it. Each of those needs the wire schema or a live
 * fixture, and the ones that matter are assertions rather than derivations - so each stays in the file that owns its
 * question: `world-state-other-farmers.test.ts` for one family's rows, and
 * `stardew-observation-budget-reachability.test.ts` for what an elision removes. This module therefore holds no
 * assertion, no fixture and no reading of the tree. It takes the parsed catalog and returns the derivation, which is
 * the only reason two files can ask the same question without asking it twice - and the reason a future one should
 * call this instead of typing the prefix rule a third time.
 * </p>
 */

/** The generated catalogue, as far as an argument's shape and an action's declared family are concerned. */
export type ActionSurfaceCatalog = Readonly<{
  actions?: readonly Readonly<{
    actionId?: unknown;
    targetFamily?: unknown;
    argumentSchema?: Readonly<Record<string, Readonly<{ type?: unknown; enum?: unknown }>>>;
  }>[];
}>;

/** One published action's argument, resolved to the row property it addresses. */
export type AddressingDeclaration = Readonly<{
  /** The action that declares the argument. */
  actionId: string;
  /** The argument's own spelling on the surface: `expectedPlayerId`. */
  argument: string;
  /** The row property it names: `playerId`. */
  property: string;
  /** The family that action declares for its target, or `null` when it declares none. */
  family: string | null;
}>;

/** `expectedPlayerId` -> `playerId`: the row property an `expected*` argument is checked against. */
export function addressingRowProperty(argumentName: string): string {
  if (!argumentName.startsWith("expected")) return argumentName;
  const rest = argumentName.slice("expected".length);
  return rest[0]!.toLowerCase() + rest.slice(1);
}

/**
 * Row property -> every published argument that names it.
 *
 * The key is DERIVED from the argument's own spelling, so a row property and the argument that reads it cannot drift
 * apart into two vocabularies: `expectedPlayerId`, `targetId` and `chestId` become the keys `playerId`, `targetId` and
 * `chestId`, and a family whose rows carry one of those keys is a family some published action names its target in.
 */
export function addressingDeclarations(
  catalog: ActionSurfaceCatalog,
): ReadonlyMap<string, readonly AddressingDeclaration[]> {
  const declarations = new Map<string, AddressingDeclaration[]>();
  for (const action of catalog.actions ?? []) {
    if (typeof action.actionId !== "string") continue;
    const family = typeof action.targetFamily === "string" ? action.targetFamily : null;
    for (const [argument, spec] of Object.entries(action.argumentSchema ?? {})) {
      if (spec?.type !== "string" || spec?.enum !== undefined || !argument.endsWith("Id")) continue;
      const property = addressingRowProperty(argument);
      declarations.set(property, [
        ...(declarations.get(property) ?? []),
        { actionId: action.actionId, argument, property, family },
      ]);
    }
  }
  return declarations;
}
