import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { auditSnapshotRendering, RENDERER_SOURCES, RENDERING_EXEMPTIONS } from "./check-snapshot-field-rendering.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

// red-proof: inject  deleting `formatCarriedCanWater`'s call and its body from a copy of `host/src/fact-brief.ts` ->
//            `fact_not_visible_to_the_companion:wateringCanFacts` (see "a field the prose stops rendering is named").
//
// Also injected, each seen red once (this file): a fact moved out of the companion's renderers and into a
// player-audience module (`fact_not_visible_to_the_companion:stamina` - the other audience printing it is not her
// reading it), a `player_only` exemption with a blank reason (`player_only_without_reason`), one whose field no
// player-audience renderer prints (`player_only_without_a_player_renderer`), a field added to `SNAPSHOT_KEYS` with no
// renderer, an exemption for a field the prose renders now (`stale_rendering_exemption`), an exemption for a field the
// wire no longer publishes (the same code, the other direction), an exemption with nobody's name on it, a mention of the
// field inside a COMMENT (not a rendering), and a wire list with no keys at all (blocked, exit 2 - never green).
//
// PROVENANCE - 2026-11-11, the run this gate exists for: `wateringCanFacts` was published in every observation
// (`water 40, 40, 38, 36, 36` of `40`), validated, coverage-listed and labelled, and `<world-state>` printed the can
// only as `1 份 喷壶` in the pack list. She shook it and narrated a gauge instead: `壶底见底了`, `壶空了正好`.
//
// PROVENANCE - 2026-11-21, the audience defect: `health` was exempted by `printedBy: "host/src/snapshot-hud.ts"`, a
// block whose only consumer in the tree was a `typeof` guard. Her own hit points were printed into a string no reader
// receives, and the gate called the field handled. That module and its block were deleted; the audience it held is still
// a member kind, declared in the proofs below with a fixture renderer.

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "product", "check-snapshot-field-rendering.mjs");
const SOURCES = {
  protocol: "host/src/bridge-protocol/observation-snapshot.ts",
  factBrief: "host/src/fact-brief.ts",
  vocabulary: "host/src/game-world-vocabulary.ts",
  hud: "host/src/snapshot-hud.ts",
  playerPanel: "host/src/player-panel.ts",
  playerHud: "host/src/player-hud.ts",
};

/** A renderer that reaches the PLAYER's own surface: the audience this tree has none of, declared here for the proofs. */
const PLAYER_HUD_RENDERER = Object.freeze({ path: SOURCES.playerHud, audience: "player" });
/** A second player-audience renderer, for the proofs that need a field the companion does NOT render. */
const PLAYER_PANEL_RENDERER = Object.freeze({ path: SOURCES.playerPanel, audience: "player" });
/**
 * The player's panel, printing a fact the companion's text no longer carries: the professions a milestone branch wrote.
 *
 * `actorDispositionDetail` was the fixture here and stopped being one: the merged paragraph prints it (`身体: …`), so an
 * exemption for it is `stale_rendering_exemption` before a `player_only` claim can be judged. `professions` is exempt and
 * printed by no companion renderer, which is the shape a `player_only` declaration needs to be testable at all.
 */
const PLAYER_PANEL = [
  'import type { Snapshot } from "../../tools/protocol.js";',
  "",
  "export function formatPlayerProfessions(snapshot: Snapshot): string {",
  "  return `professions ${String((snapshot.professions ?? []).length)}`;",
  "}",
  "",
].join("\n");
const PLAYER_HUD = [
  'import type { Snapshot } from "../../tools/protocol.js";',
  "",
  "export function formatPlayerHud(snapshot: Snapshot): string {",
  "  const ripe = Array.isArray(snapshot.harvestWhereabouts) ? snapshot.harvestWhereabouts.length : 0;",
  "  return `stamina ${String(snapshot.stamina)} exhausted ${String(snapshot.exhausted)} ripe ${String(ripe)}`;",
  "}",
  "",
].join("\n");

const readReal = (relative) => readFileSync(join(REPOSITORY_ROOT, ...relative.split("/")), "utf8");

/** A throwaway tree at the real relative paths, so the gate reads the product's own file names. */
async function withFixtureRoot(specs, run) {
  const root = mkdtempSync(join(tmpdir(), "snapshot-field-rendering-"));
  try {
    for (const [relativePath, contents] of Object.entries(specs)) {
      const path = join(root, ...relativePath.split("/"));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    }
    return await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The sources this gate reads, each optionally rewritten, as one fixture tree. */
function tree({ protocol, factBrief, vocabulary, hud } = {}) {
  return {
    [SOURCES.protocol]: protocol ?? readReal(SOURCES.protocol),
    [SOURCES.factBrief]: factBrief ?? readReal(SOURCES.factBrief),
    [SOURCES.vocabulary]: vocabulary ?? readReal(SOURCES.vocabulary),
    // The `[State HUD: …]` module was retired with the audience split; a fixture stands where it was, so a renderer that
    // reaches nobody is still expressible and `unread` still proves it clears nothing.
    [SOURCES.hud]: hud ?? "export {};\n",
  };
}

/** The tree as it would be if a player-facing surface existed: the fixture renderer that prints two wire fields. */
const treeWithAPlayerSurface = (specs = {}) => ({ ...tree(specs), [SOURCES.playerHud]: PLAYER_HUD });

/** The same, for the field the companion deliberately does not print: a player panel that states the professions. */
const treeWithAPlayerPanelSurface = (specs = {}) => ({
  ...tree(specs),
  [SOURCES.playerPanel]: PLAYER_PANEL,
});

/** The prose as it read before the water line existed: the call, and the function that produced it, gone. */
function withoutWaterLine(source) {
  return source
    .replace(
      / {2}const canWater = formatCarriedCanWater\(world\);\n {2}if \(canWater !== ""\) parts\.push\(canWater\);\n/u,
      "",
    )
    .replace(/function formatCarriedCanWater\(world: Snapshot\): string \{[\s\S]*?\n\}\n/u, "");
}

/**
 * The environment line without its body facts: the one call that hands `stamina`, `maxStamina` (and the `exhausted`
 * flag beside them) to the text she reads, gone. They are still on the wire, and a player surface may print them -
 * neither is her reading it.
 */
function withoutStaminaFact(source) {
  const before = source.split("\n").length;
  const rewritten = source.replace(
    / {4}bodyFact\(formatGameStamina\(source\.stamina, source\.exhausted, zh, source\.maxStamina\)\),\n/u,
    "",
  );
  assert.equal(rewritten.split("\n").length, before - 1, "the stamina fact is one line of the environment composition");
  return rewritten;
}

function withoutStaminaInFactBrief(source) {
  return source.replace(/\bstamina\b/gu, "staminaHidden").replace(/\bexhausted\b/gu, "exhaustedHidden");
}

const codes = (violations) => violations.map((violation) => violation.code);
const dispositionOf = (reading, field) => reading.dispositions.find((entry) => entry.field === field);

test("every wire field is in her view or carries an owner, and the reading states both other audiences", () => {
  const reading = auditSnapshotRendering({ root: REPOSITORY_ROOT });
  assert.deepEqual(codes(reading.violations), [], "the tree's own fields are all accounted for");
  assert.ok(reading.examined >= 100, `examined ${String(reading.examined)} fields, too few to be the wire's own list`);
  assert.equal(
    reading.rendered + reading.exempt,
    reading.examined,
    "each field is exactly one of rendered-to-her and exempt, so the three numbers describe one population",
  );
  // The figure that would have prevented the run: the can's own water, rendered by the prose composer.
  const can = dispositionOf(reading, "wateringCanFacts");
  assert.equal(can?.renderedBy, SOURCES.factBrief, "wateringCanFacts is rendered by the composer she reads");
  assert.equal(can?.renderedTo, "model", "and the report says the audience is hers");
  // The fact the audience split exposed: her own hit points, in the text she reads instead of in a block no reader
  // receives. It was exempt until this unit, and the exemption's stale check is what forced the rendering.
  const health = dispositionOf(reading, "health");
  assert.equal(health?.renderedBy, SOURCES.factBrief, "her own health is composed for her, not for a module");
  assert.equal(health?.renderedTo, "model", "and it reaches nobody else first");
  // Every exemption names its owner and its reason, which is what makes it a debt rather than a silence.
  for (const field of Object.keys(RENDERING_EXEMPTIONS)) {
    const entry = RENDERING_EXEMPTIONS[field];
    assert.ok(typeof entry.owedBy === "string" && entry.owedBy.trim() !== "", `${field}: an exemption needs an owner`);
    assert.ok(typeof entry.reason === "string" && entry.reason.trim() !== "", `${field}: an exemption needs a reason`);
  }
  // THE AUDIENCE SPLIT THIS UNIT COMPLETED. The three facts the retired `[State HUD: …]` block was the only printer of
  // are in the paragraph she reads, so nothing is left printed into a string with no reader.
  const ripe = dispositionOf(reading, "harvestWhereabouts");
  assert.equal(ripe?.renderedBy, SOURCES.vocabulary, "the whole-map ripe-crop count is in the paragraph she reads");
  assert.equal(ripe?.renderedTo, "model", "and it reaches her, not a block beside her");
  const held = dispositionOf(reading, "actorDispositionKind");
  assert.equal(
    held?.renderedBy,
    SOURCES.vocabulary,
    "what holds her body is stated every turn, not only after a refusal",
  );
  assert.equal(held?.renderedTo, "model", "and the report says the audience is hers");
  const canAct = dispositionOf(reading, "actionable");
  assert.equal(canAct?.renderedBy, SOURCES.vocabulary, "so is whether a new command can take the body");
  // Nothing in the tree prints a wire key on the player's own surface: `dialogue-web`'s Game panel reads
  // `game_browser_api/v1` (connection, instance, compatibility, capabilities, outcome), not a `Snapshot`. The zero is
  // measured and reported rather than assumed, so the day a player surface prints one, this line changes.
  assert.equal(reading.printedToThePlayer, 0, "no player-audience renderer prints a wire field today");
  assert.ok(
    reading.printedToNoReader === 0,
    `printed into text with no reader ${String(reading.printedToNoReader)}, but no such renderer is left in the tree`,
  );
  process.stdout.write(
    `snapshot_field_rendering examined ${String(reading.examined)} · in her view ${String(reading.rendered)} · ` +
      `exempt ${String(reading.exempt)} · for the player ${String(reading.printedToThePlayer)} · ` +
      `for no reader ${String(reading.printedToNoReader)}\n`,
  );
});

test("a field the prose stops rendering is named, so a published fact cannot go quiet again", async () => {
  const reading = await withFixtureRoot(tree({ factBrief: withoutWaterLine(readReal(SOURCES.factBrief)) }), (root) =>
    auditSnapshotRendering({ root }),
  );
  assert.deepEqual(
    codes(reading.violations),
    ["fact_not_visible_to_the_companion:wateringCanFacts"],
    "exactly the field the prose stopped rendering, named",
  );
  assert.equal(reading.status, "failed");
});

test("a fact printed only for the player is named, because the player's surface is not her view", async () => {
  const reading = await withFixtureRoot(
    treeWithAPlayerSurface({
      vocabulary: withoutStaminaFact(readReal(SOURCES.vocabulary)),
      factBrief: withoutStaminaInFactBrief(readReal(SOURCES.factBrief)),
    }),
    (root) => auditSnapshotRendering({ root, renderers: [...RENDERER_SOURCES, PLAYER_HUD_RENDERER] }),
  );
  assert.deepEqual(
    codes(reading.violations),
    [
      "fact_not_visible_to_the_companion:stamina",
      "fact_not_visible_to_the_companion:maxStamina",
      "fact_not_visible_to_the_companion:exhausted",
    ],
    "the fields the player's panel prints and the companion's text does not",
  );
  assert.equal(dispositionOf(reading, "stamina")?.renderedTo, "player", "the report names the audience that got it");
  assert.equal(dispositionOf(reading, "stamina")?.printedBy, SOURCES.playerHud, "and the surface that printed it");
});

test("a player_only declaration must say why, and the player surface must really print the field", async () => {
  // `professions` is the fixture because it is exempt and NOT rendered by the companion's paragraph: a
  // declaration that "the player has it" can be tested there without a stale-rendering check masking the answer.
  const declared = { reason: "the player's panel shows it", owedBy: "host/src/fact-brief.ts", player_only: " " };
  const blank = await withFixtureRoot(treeWithAPlayerPanelSurface(), (root) =>
    auditSnapshotRendering({
      root,
      renderers: [...RENDERER_SOURCES, PLAYER_PANEL_RENDERER],
      exemptions: { ...RENDERING_EXEMPTIONS, professions: declared },
    }),
  );
  assert.deepEqual(
    codes(blank.violations),
    ["player_only_without_reason:professions"],
    "a declaration with no reason is the defect it was meant to document",
  );

  const unbacked = await withFixtureRoot(tree(), (root) =>
    auditSnapshotRendering({
      root,
      exemptions: {
        ...RENDERING_EXEMPTIONS,
        professions: { ...declared, player_only: "the player's panel counts the professions" },
      },
    }),
  );
  assert.deepEqual(
    codes(unbacked.violations),
    ["player_only_without_a_player_renderer:professions"],
    "no player-audience renderer prints it, so 'the player has it' is a claim nothing holds",
  );

  // The declaration holds only where BOTH are true: a written reason, and a player surface that prints the field.
  const backed = await withFixtureRoot(treeWithAPlayerPanelSurface(), (root) =>
    auditSnapshotRendering({
      root,
      renderers: [...RENDERER_SOURCES, PLAYER_PANEL_RENDERER],
      exemptions: {
        ...RENDERING_EXEMPTIONS,
        professions: {
          ...declared,
          player_only:
            "the player's panel counts the professions; she reads the milestone's own answer instead when it is chosen",
        },
      },
    }),
  );
  assert.deepEqual(codes(backed.violations), [], "a reason and a real player rendering make the declaration hold");
});

test("a renderer that reaches nobody clears nothing, whenever one reappears", async () => {
  // The rule `unread` exists for is a rule about AUDIENCES, not about one module: a string nobody reads is not a
  // surface. The `[State HUD: …]` block was that module and is gone; the proof keeps working by declaring an unread
  // renderer in the fixture, so the next one cannot clear an exemption either.
  const reading = await withFixtureRoot(
    tree({
      hud: [
        'import type { Snapshot } from "../../tools/protocol.js";',
        "",
        "export function formatHud(snapshot: Snapshot): string {",
        "  return `professions ${String((snapshot.professions ?? []).length)}`;",
        "}",
        "",
      ].join("\n"),
    }),
    (root) =>
      auditSnapshotRendering({
        root,
        renderers: [...RENDERER_SOURCES, { path: SOURCES.hud, audience: "unread" }],
      }),
  );
  const held = dispositionOf(reading, "professions");
  assert.equal(held?.renderedTo, "neither", "text delivered to nobody is not text she read");
  assert.equal(held?.printedBy, SOURCES.hud, "the report still names the module that printed it");
  assert.equal(held?.printedTo, "unread", "and where that module's text goes");
  assert.deepEqual(codes(reading.violations), [], "the exemption is what holds the field, not a rendering claim");
});

test("a field the wire grows is named on the day it arrives, with no edit here", async () => {
  const protocol = readReal(SOURCES.protocol).replace(
    "export const SNAPSHOT_KEYS = [",
    'export const SNAPSHOT_KEYS = [\n  "brandNewFamily",',
  );
  const reading = await withFixtureRoot(tree({ protocol }), (root) => auditSnapshotRendering({ root }));
  assert.deepEqual(codes(reading.violations), ["fact_not_visible_to_the_companion:brandNewFamily"]);
});

test("an exemption expires both ways: rendered now, or no longer published", async () => {
  const rendered = await withFixtureRoot(tree(), (root) =>
    auditSnapshotRendering({
      root,
      exemptions: { ...RENDERING_EXEMPTIONS, stamina: RENDERING_EXEMPTIONS.warps },
    }),
  );
  assert.deepEqual(
    codes(rendered.violations),
    ["stale_rendering_exemption:stamina"],
    "a field she reads needs no exemption",
  );
  const gone = await withFixtureRoot(tree(), (root) =>
    auditSnapshotRendering({
      root,
      exemptions: { ...RENDERING_EXEMPTIONS, retiredField: RENDERING_EXEMPTIONS.warps },
    }),
  );
  assert.deepEqual(
    codes(gone.violations),
    ["stale_rendering_exemption:retiredField"],
    "an exemption for a field the wire dropped exempts nothing",
  );
});

test("an exemption with nobody's name on it is a fact quietly left out", async () => {
  const reading = await withFixtureRoot(tree(), (root) =>
    auditSnapshotRendering({
      root,
      exemptions: { ...RENDERING_EXEMPTIONS, catalogRevision: { reason: "someone looked", owedBy: " " } },
    }),
  );
  assert.deepEqual(
    codes(reading.violations),
    ["exemption_without_owner:catalogRevision"],
    "the exemption is not accepted on a blank owner",
  );
});

test("a mention inside a comment is not a rendering", async () => {
  const commented = tree({
    factBrief: `${withoutWaterLine(readReal(SOURCES.factBrief))}\n// wateringCanFacts: the can's water is rendered elsewhere\n`,
  });
  const reading = await withFixtureRoot(commented, (root) => auditSnapshotRendering({ root }));
  assert.deepEqual(
    codes(reading.violations),
    ["fact_not_visible_to_the_companion:wateringCanFacts"],
    "the gate reads code, not its own documentation",
  );
});

test("a wire list with no keys is blocked, not green", async () => {
  const protocol = readReal(SOURCES.protocol).replace(
    /export const SNAPSHOT_KEYS = \[[\s\S]*?\] as const;/u,
    "export const SNAPSHOT_KEYS = [] as const;",
  );
  const reading = await withFixtureRoot(tree({ protocol }), (root) => auditSnapshotRendering({ root }));
  assert.equal(reading.status, "blocked", "an unreadable population cannot pass");
  assert.equal(reading.examined, 0);

  await withFixtureRoot(tree({ protocol }), (root) => {
    const result = spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" });
    assert.equal(result.status, 2, `the CLI exits 2 on no population, printed: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /no snapshot field was examined/u);
    return null;
  });
});
