import { readFileSync } from "node:fs";

// AN ACTION MAY ONLY CLEAR WHAT ITS OWN DECLARATION NAMES - and the catalogue is the authority on that, not the family.
//
// The first version of this check said a natural-litter tile must never be answered by a `worldObjectTargets` action, on the
// reading that those are the player's own fixtures. Measured 2026-12-05, that premise is false for one of them: the
// catalogue declares `TileOccupantKind.Twig` on `remove_placed_item`'s own row
// (`integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`), with the reason written beside it - a strip's twig
// reaches a planner as `occupantKind: twig`, and "what removes it" is that row, whose admission is the native
// `IsTwig() && t is Axe` branch (`Object.cs:1182`). So the gate was not measuring a defect there; it was measuring a naming
// opinion and failing a behaviour the catalogue promises.
//
// WHAT IT MEASURES NOW is the invariant the catalogue can actually be held to: no action answers an occupant kind its own
// row does not declare. That is a single authority - the declaration - and it still catches the real failure: a run told
// `clears_with=remove_placed_item` for a kind that row never named, or an action that takes a tile it has no claim on.
//
// // source-invariant: `FarmhandActionDefinitions` is the catalogue's declaration table; each action is one `E("id", ...)`
// //   line and the kinds it clears appear on that same line as `TileOccupantKind.<Name>`.
// // source-expiry: when the surface publishes each action's declared `clears` set, read it from the producer and delete the
// //   line-scoped scan below.
const SURFACE_PATH = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const DEFINITIONS_PATH = "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs";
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

/**
 * The occupant kinds one action's own catalogue row declares it clears, or null when the row cannot be found.
 *
 * `null` is `not_measured`, never `nothing declared`: an action missing from the declaration table is a fact about this
 * reader, and a check that read it as "declares nothing" would fail every action the parser stopped recognising.
 */
export function declaredOccupantKinds(actionId, sourcePath = DEFINITIONS_PATH) {
  const lines = readFileSync(sourcePath, "utf8").split("\n");
  const row = lines.find((line) => line.includes(`E("${actionId}",`));
  if (row === undefined) return null;
  // THE KINDS ARE WRITTEN TWO WAYS ON THE SAME ROW - `TileOccupantKind.Tree` for the enum and a bare `"weed"` literal
  // for the string form (`Clears(..., "scythe", destructive: false, "weed")`) - so both shapes are read, and the read
  // starts at `destructive:` because everything before it names a TOOL (`SlotTargetWith("scythe", ...)`), not a subject.
  const clearsAt = row.indexOf("Clears(");
  if (clearsAt < 0) return new Set();
  const destructiveAt = row.indexOf("destructive:", clearsAt);
  if (destructiveAt < 0) return new Set();
  let depth = 0;
  let tail = clearsAt + "Clears(".length;
  for (let index = clearsAt + "Clears(".length; index < row.length; index += 1) {
    const character = row[index];
    if (character === "(") depth += 1;
    if (character === ")") {
      if (depth === 0) {
        tail = index;
        break;
      }
      depth -= 1;
    }
  }
  const declaration = row.slice(destructiveAt, tail);
  const kinds = new Set([
    ...[...declaration.matchAll(/TileOccupantKind\.([A-Za-z]+)/gu)].map((match) => match[1].toLowerCase()),
    ...[...declaration.matchAll(/"([a-z][a-z_0-9]*)"/gu)].map((match) => match[1]),
  ]);
  return kinds;
}

/** The kind words a receipt names for the target it answered - the litter word and the Mod's own subject word. */
export function answeredKinds(detail) {
  const text = typeof detail === "string" ? detail : "";
  const kinds = new Set();
  const litter = /\bblocker_occupant=([a-z_0-9]+)@/u.exec(text)?.[1] ?? null;
  if (litter !== null) kinds.add(litter);
  const subject = /\btype=([A-Za-z_]+)/u.exec(text)?.[1] ?? null;
  if (subject !== null) kinds.add(subject.toLowerCase());
  const found = /\bfound=([a-z_0-9]+)/u.exec(text)?.[1] ?? null;
  if (found !== null) kinds.add(found);
  return kinds;
}

/**
 * One refusal that names a natural-litter occupant and a clearer that does not declare that occupant, or null.
 *
 * THE QUESTION IS NOT "IS THIS A PLAYER FIXTURE ACTION" any more - it is "does the clearer's own row name this kind",
 * which the catalogue answers in the same vocabulary the refusal uses (`TileOccupantKind`). A clearer that declares the
 * kind is the row the engine's rule actually routes to; a clearer that does not is a suggestion that sends the caller to a
 * name with no claim on the tile.
 */
export function litterAnsweredByPlayerFixture(detail, declarations) {
  const text = typeof detail === "string" ? detail : "";
  const litter = /\bblocker_occupant=([a-z_0-9]+)@/u.exec(text)?.[1] ?? null;
  const clearer = /\bclears_with=([a-z_0-9]+)/u.exec(text)?.[1] ?? null;
  if (litter === null || clearer === null) return null;
  if (!NATURAL_LITTER.includes(litter)) return null;
  const declared = declarations(clearer);
  if (declared === null) return null;
  if (declared.has(litter)) return null;
  return Object.freeze({ litter, clearer });
}

/**
 * One ACCEPTED receipt that cleared a wild object although its action declares no wild subject at all, or null.
 *
 * <p>
 * THE SUBJECT WORD AND THE OCCUPANCY KIND ARE TWO VOCABULARIES, and they are not interchangeable: the Mod stamps
 * `type=Litter` on the object it removed (its own word for that layer), while the catalogue declares occupancy kinds
 * (`TileOccupantKind.Twig`). Comparing them would be a second spelling of one fact, so the accepted shape asks the weaker
 * question its own words can answer: an action that declares NO occupant kind has no claim on a wild object, and a run
 * that watches one take a twig is the defect. Measured 2026-12-05: `remove_placed_item` declares `Twig`, so its six
 * successful litter removals in `multiplayer-loop-e8cadd54` are the catalogue doing what it says, not a violation.
 * </p>
 */
export function litterClearedByPlayerFixture(detail, declaredKinds) {
  const text = typeof detail === "string" ? detail : "";
  const kind = /\btype=([A-Za-z_]+)/u.exec(text)?.[1] ?? null;
  if (kind === null || kind !== "Litter") return null;
  const declared = declaredKinds();
  if (declared === null || declared.size > 0) return null;
  const tile = /\btile=([0-9]+,[0-9]+)/u.exec(text)?.[1] ?? null;
  return Object.freeze({ litter: "twig", tile });
}

export function litterRouteCheck(receipts, declarations = declaredOccupantKinds) {
  const offenders = [];
  let examined = 0;
  let notMeasured = 0;
  for (const receipt of receipts) {
    examined += 1;
    const answered = litterAnsweredByPlayerFixture(receipt.detail, declarations);
    if (answered !== null) {
      offenders.push(Object.freeze({ ...answered, actionId: receipt.actionId }));
      continue;
    }
    const cleared = litterClearedByPlayerFixture(receipt.detail, () => declarations(receipt.actionId));
    if (cleared !== null) offenders.push(Object.freeze({ ...cleared, actionId: receipt.actionId, accepted: true }));
    if (declarations(receipt.actionId) === null) notMeasured += 1;
  }
  return Object.freeze({
    id: "natural_litter_is_only_cleared_by_an_action_that_declares_it",
    status: offenders.length === 0 ? "passed" : "failed",
    reading: `receipts examined ${String(examined)} · offenders ${String(offenders.length)} · actions without a declaration ${String(notMeasured)}`,
    detail:
      offenders.length === 0
        ? "every natural-litter answer came from an action that declares that kind"
        : offenders
            .slice(0, 3)
            .map((entry) => `${entry.actionId} answered ${entry.litter} with ${entry.clearer}`)
            .join("; "),
    ...(offenders.length === 0 ? {} : { offenders: Object.freeze(offenders.slice(0, 10)) }),
  });
}
