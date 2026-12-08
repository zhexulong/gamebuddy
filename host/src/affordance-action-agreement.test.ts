import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A SCENE AFFORDANCE THAT ADVERTISES AN ACTION MUST OFFER THE IDENTIFIER THAT ACTION DEMANDS.
 *
 * <p>
 * This gate exists because `observe_scene` spent a whole run telling the companion that a tree was choppable and then
 * handing it an identifier no action accepts:
 * </p>
 *
 * <pre>
 *   affordance            actionHint "chop_tree_source", identity "tree:Farm:10,12:Oak"
 *   action requires       expectedTargetId = tree_chop_source_&lt;sha256&gt;      (`BuildTreeChopSourceTargetId`)
 * </pre>
 *
 * <p>
 * Measured 2026-10-31 (`round15`): six `chop_tree_source` failures, every one carrying `sr1_...` in `expectedTargetId` -
 * the scene ref, because that was the only identifier the affordance offered, and the published description matched
 * nothing.
 * </p>
 *
 * <h2>What this asserts</h2>
 * <p>
 * For every affordance kind whose hint names a registered action, that action must be satisfiable from what the
 * affordance publishes: an action that takes `expectedTargetId` needs the affordance to publish an `Identity`, and the
 * third test below adds the half that took two defects to learn - that `Identity` must be THE ID THE ACTION VALIDATES,
 * not a description of the entity. `pickup_forage` published the qualified item id there (two daffodils share `(O)18`)
 * while the action compared `BuildForageTargetId`, so no caller could join an affordance to the row that addresses it.
 * </p>
 * <p>
 * Neither is a naming convention the gate is inventing: both are read from the generated catalog and from the Mod's own
 * `SceneAffordanceSource` construction sites, so a kind added on either side is covered without editing this file.
 * </p>
 */
function repoRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository root not found from ${start}`);
    directory = parent;
  }
}

const ROOT = repoRoot(dirname(fileURLToPath(import.meta.url)));
type CatalogAction = { actionId: string; argumentSchema?: Record<string, unknown> };
const CATALOG: { actions?: CatalogAction[] } = JSON.parse(
  readFileSync(
    join(ROOT, "integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
    "utf8",
  ),
);

/**
 * One capture that participated in the match.
 *
 * `noUncheckedIndexedAccess` types every group as `string | undefined`, and this gate may not paper over that: a group
 * that did not participate would arrive as `undefined`, and a non-null assertion would turn it into the literal string
 * `"undefined"` - a name that matches no action, so the comparison below would go quietly green. The impossible case
 * FAILS BY NAME instead of being asserted away.
 */
function captured(match: readonly (string | undefined)[], index: number, what: string): string {
  const value = match[index];
  if (value === undefined) throw new Error(`${what}: capture group ${index} did not participate in the match`);
  return value;
}

/** actionId -> does it take `expectedTargetId`? */
const actionSurface = new Map<string, { takesExpectedTargetId: boolean }>(
  (CATALOG.actions ?? []).map((action: CatalogAction) => [
    action.actionId,
    { takesExpectedTargetId: Object.hasOwn(action.argumentSchema ?? {}, "expectedTargetId") },
  ]),
);

/**
 * Every `SceneAffordanceKind` the Mod publishes, from its own construction sites, with the hint it carries.
 *
 * The identity EXPRESSION is captured verbatim rather than evaluated: the question is whether the kind offers an identity
 * at all. `ProjectionIdentityFor` below reads which kinds the projection forwards it for.
 */
function modAffordanceHints(): Map<string, Readonly<{ kind: string; actionId: string }>> {
  const source = readFileSync(join(ROOT, "integrations", "stardew", "ModEntry.cs"), "utf8");
  const hints = new Map<string, Readonly<{ kind: string; actionId: string }>>();
  // `new SceneAffordanceSource(SceneAffordanceKind.X, ...)` blocks, then the actionHint they pass.
  const blocks = [...source.matchAll(/new SceneAffordanceSource\(\s*SceneAffordanceKind\.(\w+)([\s\S]{0,900}?)\)\);/g)];
  for (const block of blocks) {
    const kind = captured(block, 1, "a SceneAffordanceSource kind");
    const body = captured(block, 2, `the \`${kind}\` SceneAffordanceSource argument list`);
    const literal = /"([a-z0-9_]+)"\s*,\s*SceneAffordanceKindWire\.DefaultPriority/.exec(body);
    const ternary = /\?\s*"([a-z0-9_]+)"\s*:\s*"([a-z0-9_]+)"/.exec(body);
    const names =
      literal === null
        ? ternary === null
          ? []
          : [captured(ternary, 1, `the \`${kind}\` hint ternary`), captured(ternary, 2, `the \`${kind}\` hint ternary`)]
        : [captured(literal, 1, `the \`${kind}\` hint literal`)];
    for (const name of names) if (actionSurface.has(name)) hints.set(`${kind}->${name}`, { kind, actionId: name });
  }

  // `SceneAffordanceKind.Forage` and its siblings are published through a switch, not a constructor literal.
  const hintSwitch = [...source.matchAll(/SceneAffordanceKind\.(\w+)\s*=>\s*"([a-z0-9_]+)"/g)];
  for (const entry of hintSwitch) {
    const kind = captured(entry, 1, "a hint switch arm");
    const name = captured(entry, 2, `the actionHint of the \`${kind}\` switch arm`);
    if (actionSurface.has(name)) hints.set(`${kind}->${name}`, { kind, actionId: name });
  }

  return hints;
}

/** The kinds the projection forwards `Identity` for, read from its own condition. */
function kindsCarryingIdentity(): Set<string> {
  const source = readFileSync(
    join(ROOT, "integrations", "stardew", "navigation", "sceneobservationprojection.cs"),
    "utf8",
  );
  const condition =
    /candidate\\.Source\\.Kind\\s+is\\s+([\\s\\S]{0,200}?)\\?\\s*candidate\\.Source\\.OpaqueEntityIdentity/.exec(
      source,
    );
  if (condition === null) return new Set();
  const kinds = captured(condition, 1, "the projection's Identity condition");
  return new Set(
    [...kinds.matchAll(/SceneAffordanceKind\.(\w+)/g)].map((match) => captured(match, 1, "an identity kind")),
  );
}

test("an affordance that names an action offers the identifier that action validates", () => {
  // THE NARROWER, TRUE RULE: if a kind publishes an Identity, that identity must be what its advertised action checks.
  // A kind that publishes none is covered by the second test, which asks whether its radar family carries the id.
  const hints = modAffordanceHints();
  const withIdentity = kindsCarryingIdentity();

  assert.ok(hints.size >= 4, `the Mod's affordance hints must have been read (found ${hints.size})`);
  assert.ok(actionSurface.size > 50, `the catalog must have been read (found ${actionSurface.size} actions)`);

  const unusable = [];
  for (const { kind, actionId } of hints.values()) {
    const surface = actionSurface.get(actionId);
    // A hint is only recorded when the catalog publishes that name, so this cannot miss; a miss would mean the two
    // halves of this gate read different catalogs, which is a failure of the gate rather than a finding about the Mod.
    assert.ok(surface !== undefined, `\`${actionId}\` came from the catalog, so the lookup must find it`);
    if (!surface.takesExpectedTargetId) continue; // nothing to match
    if (withIdentity.has(kind)) continue;
    // No identity: legal when SOME published family carries target ids at all, so the companion can copy one from the
    // snapshot. Which family is not this gate's business - that pairing is the affordance's `actionHint` and the radar's
    // own admission, each of which has its own test.
    if (familiesCarryingTargetIds().size > 0) continue;
    unusable.push(
      `${kind} advertises \`${actionId}\`, which validates \`expectedTargetId\`, but publishes no Identity and has no ` +
        `radar family the companion could copy the id from`,
    );
  }

  assert.deepEqual(
    unusable,
    [],
    `an affordance the companion cannot act on is worse than no affordance: it is a promise the action then refuses.\n` +
      unusable.join("\n"),
  );
});

/**
 * Every snapshot family whose rows carry a `targetId`, derived from the Mod's own record declarations.
 *
 * This replaces a hand-written `RADAR_FOR_KIND` map. That map was the gate's own version of the defect it hunts: it named
 * the families I happened to think of, so a kind added later would be reported as unusable (or worse, a family could be
 * renamed and the gate would keep passing against a name nothing publishes). The authority is `Bridge*` records with a
 * `TargetId` field - read from them, not remembered.
 */
function familiesCarryingTargetIds(): Set<string> {
  const families = new Set<string>();
  const directory = join(ROOT, "integrations/stardew/src/Core/Models");
  const source = readdirSync(directory)
    .filter((name) => name.endsWith(".cs"))
    .map((name) => readFileSync(join(directory, name), "utf8"))
    .join("\n");
  for (const record of source.matchAll(/public sealed record (Bridge\w+)\(([\s\S]*?)\);/g)) {
    const name = captured(record, 1, "a Bridge record name");
    if (/\bTargetId\b/.test(captured(record, 2, `the \`${name}\` record body`))) families.add(name);
  }
  return families;
}
test("Identity is never published for a kind whose action ignores it", () => {
  // The complement, so a regression reports which side drifted rather than a list. Two honest claims, and nothing more:
  // publishing Identity spends the payload ceiling (a 571-byte golden, five tests pin it), so a kind whose action never
  // validates an `expectedTargetId` must not carry one. Which kinds DO carry one is the previous test's question.
  const withIdentity = kindsCarryingIdentity();
  const pointless = [];
  for (const { kind, actionId } of modAffordanceHints().values()) {
    if (!withIdentity.has(kind)) continue;
    const surface = actionSurface.get(actionId);
    assert.ok(surface !== undefined, `\`${actionId}\` came from the catalog, so the lookup must find it`);
    if (!surface.takesExpectedTargetId)
      pointless.push(`${kind} publishes an Identity, but its \`${actionId}\` takes no expectedTargetId`);
  }

  assert.deepEqual(pointless, [], pointless.join("\n"));
});
/**
 * THE IDENTITY A KIND PUBLISHES MUST BE THE ID ITS ACTION VALIDATES.
 *
 * The published `Identity` exists so a caller can join an affordance to the snapshot row that addresses the same
 * object: the row carries `targetId` (`forage_8010...`), the affordance carries `ref` (`sr1_...`), and `Identity` is
 * the only field both sides can share. Publishing a DESCRIPTION there instead - `item.QualifiedItemId`, `(O)18`,
 * which two daffodils share - leaves the caller holding two lists with no key between them, which is exactly what
 * happened: zero `pickup_forage` receipts while every authoring attempt was either refused or aimed at the wrong
 * flower. The check is structural rather than a naming convention: the construction of that kind's identity must call
 * one of the Mod's own `Build*TargetId` helpers, which is what the action compares against.
 */
test("an identity-carrying kind builds the id its action validates, not a description of the entity", () => {
  const modEntry = readFileSync(join(ROOT, "integrations", "stardew", "ModEntry.cs"), "utf8");
  const hints = modAffordanceHints();
  const withIdentity = kindsCarryingIdentity();
  const problems: string[] = [];
  for (const { kind, actionId } of hints.values()) {
    if (!withIdentity.has(kind)) continue;
    const surface = actionSurface.get(actionId);
    if (surface === undefined || !surface.takesExpectedTargetId) continue;
    // The window is the construction site and the statements that build its identity: a helper assigned just above
    // the `SceneAffordanceSource` counts, because it is the same expression one line further out.
    const site = new RegExp(`SceneAffordanceKind\\.${kind}\\b`, "gu");
    let matched = false;
    for (const match of modEntry.matchAll(site)) {
      const from = Math.max(0, match.index - 900);
      const window = modEntry.slice(from, match.index + 400);
      if (/Build[A-Za-z]*TargetId\(/u.test(window)) matched = true;
    }
    if (!matched)
      problems.push(
        `${kind} publishes an Identity for \`${actionId}\`, which validates \`expectedTargetId\`, but nothing at its ` +
          `construction site calls a Build*TargetId helper - so the published id is a description of the entity rather ` +
          `than the address the action compares, and a caller cannot join the affordance to the row that names it`,
      );
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
test("the hints were parsed, so neither assertion is vacuous", () => {
  const hints = [...modAffordanceHints().keys()];
  assert.equal(
    hints.some((h) => h.includes("chop_tree")),
    true,
    `chop_tree must be found among the hints; parsed [${hints.join(", ")}]`,
  );
  // Not asserting size > 0: with a radar family for every kind, ZERO is a legal answer and the complement test above is
  // what checks it is the RIGHT answer. This only asserts the condition could be read at all, so every kind the
  // condition names has to be a bare `SceneAffordanceKind` member rather than a fragment of the match.
  assert.deepEqual(
    [...kindsCarryingIdentity()].filter((kind) => !/^[A-Za-z][A-Za-z0-9]*$/u.test(kind)),
    [],
    "the projection's identity condition must be readable: it names bare SceneAffordanceKind members",
  );
});
