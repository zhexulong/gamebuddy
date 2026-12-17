import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { previewStCard } from "../st-card-import.js";
import { validateWorldBook } from "../worldbook.js";
import { buildPresetArtifacts, renderArtifact, validateCardSource, validatePresetProject } from "./preset-artifacts.js";

/**
 * The reviewed preset's Tavern artifacts are GENERATED, and this is the gate that keeps them generated.
 *
 * SillyTavern's own documents describe one arrangement (see `preset-artifacts.ts`): the world file is the runtime object,
 * and a card's `character_book` is that file embedded for transport - built at export, converted back at import
 * (`ref/external/SillyTavern/src/endpoints/characters.js:628-644`,
 * `ref/external/SillyTavern/public/scripts/world-info.js:5617-5674`). Two authored copies therefore always drift, and
 * this preset had already drifted: one entry said `constant: false` in the card while the book - the copy that reaches
 * the prompt - said `constant: true`, and the only guard was a hand-written mirror test comparing entry CONTENT.
 *
 * So the assertion is no longer "the two files agree about their words". It is "the committed artifacts ARE the build of
 * the committed sources", which makes any disagreement impossible rather than merely detected, plus the conformance
 * checks that say the built files are what SillyTavern reads.
 *
 * COMMITTED text only (`git show HEAD:...`), for the reason `default-companion-preset.test.ts` states: a lane editing the
 * preset commits the sources AND the regenerated artifacts, and until it does this gate is red on purpose. A missing git
 * object is a failure, never a fall back to the working tree - a fallback would compare the tree against itself.
 */
const PRESET_RELATIVE = "assets/tavern/presets/default-companion";

function presetDirectory(): string {
  for (const candidate of [process.cwd(), resolve(process.cwd(), ".."), resolve(process.cwd(), "..", "..")]) {
    if (existsSync(join(candidate, PRESET_RELATIVE, "project.json"))) return join(candidate, PRESET_RELATIVE);
  }
  throw new Error("reviewed_preset_project_not_findable");
}

const ROOT = resolve(presetDirectory(), "..", "..", "..");

/** One committed preset file's text, read from the object store rather than the disk. */
function committed(name: string): string {
  const relative = `${PRESET_RELATIVE}/${name}`;
  try {
    return execFileSync("git", ["show", `HEAD:${relative}`], { cwd: ROOT, encoding: "utf8" });
  } catch {
    throw new Error(`committed_asset_unreadable:${relative}`);
  }
}

function committedJson(name: string): unknown {
  return JSON.parse(committed(name));
}

const project = validatePresetProject(committedJson("project.json"));
const committedArtifacts = buildPresetArtifacts(
  project,
  validateCardSource(committedJson(project.cardSource)),
  validateWorldBook(committedJson(project.worldbookSource)),
);

/**
 * The same parity, read from the WORKING TREE: an editing-time check, never the gate.
 *
 * "The files on disk are the build of the sources on disk" separates "I regenerated after my edit" from "I forgot to",
 * and it is the arm a lane can see green before committing. The committed arms above are what guard the release, named
 * for the text they read.
 */
test("the working tree's artifacts are the build of the working tree's sources", () => {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(presetDirectory(), name), "utf8"));
  const built = buildPresetArtifacts(
    validatePresetProject(read("project.json")),
    validateCardSource(read(project.cardSource)),
    validateWorldBook(read(project.worldbookSource)),
  );
  for (const [name, value] of [
    [project.artifact, built.card],
    [project.worldbookArtifact, built.worldbook],
  ] as const)
    assert.equal(
      readFileSync(join(presetDirectory(), name), "utf8"),
      renderArtifact(value),
      `\`${name}\` on disk is stale; run \`node host/scripts/build-tavern-preset.mjs\``,
    );
});

test("the committed card is the build of the committed sources", () => {
  assert.equal(
    committed(project.artifact),
    renderArtifact(committedArtifacts.card),
    `\`${project.artifact}\` is not what \`${project.cardSource}\` + \`${project.worldbookSource}\` build. ` +
      "Edit the sources, then run `node host/scripts/build-tavern-preset.mjs` and commit the artifact it writes",
  );
});

test("the committed flat world book is the build of the committed sources", () => {
  assert.equal(
    committed(project.worldbookArtifact),
    renderArtifact(committedArtifacts.worldbook),
    `\`${project.worldbookArtifact}\` is stale for the same reason; regenerate it with the same command`,
  );
});

test("the generated card carries only spec fields on an entry, and ST's own settings live in extensions", () => {
  const card = committedJson(project.artifact) as {
    data: { character_book: { entries: readonly Record<string, unknown>[]; name: string } };
  };
  const specFields = new Set([
    "keys",
    "content",
    "extensions",
    "enabled",
    "insertion_order",
    "case_sensitive",
    "name",
    "priority",
    "id",
    "comment",
    "selective",
    "secondary_keys",
    "constant",
    "position",
  ]);
  const insertedOrders: number[] = [];
  for (const [index, entry] of card.data.character_book.entries.entries()) {
    const unknown = Object.keys(entry).filter((field) => !specFields.has(field));
    assert.deepEqual(unknown, [], `character_book.entries[${String(index)}] carries non-spec field(s)`);
    // The spec's required members (`ref/external/SillyTavern/src/types/spec-v2.d.ts`).
    for (const required of ["keys", "content", "extensions", "enabled", "insertion_order"])
      assert.ok(entry[required] !== undefined, `character_book.entries[${String(index)}] is missing ${required}`);
    // ST reads its own settings from `extensions` ONLY (`world-info.js:5626-5670`); a top-level copy is a dead field.
    for (const stOnly of ["selectiveLogic", "depth", "role", "order", "sticky", "cooldown", "probability"])
      assert.ok(
        entry[stOnly] === undefined,
        `character_book.entries[${String(index)}].${stOnly} is a field SillyTavern never reads at that level`,
      );
    insertedOrders.push(entry.insertion_order as number);
  }
  assert.deepEqual(
    insertedOrders,
    [...insertedOrders].sort((left, right) => left - right),
    "insertion_order is not ascending, so the card's order disagrees with the book's order",
  );
});

test("the card names a literal world and points its character at that same world", () => {
  const card = committedJson(project.artifact) as {
    data: { extensions: { world?: unknown }; character_book: { name?: unknown } };
  };
  assert.equal(
    card.data.character_book.name,
    project.worldbookName,
    "character_book.name is not the project's world name",
  );
  assert.equal(
    card.data.extensions.world,
    project.worldbookName,
    "data.extensions.world does not name the book, so ST imports the character with no linked world",
  );
  assert.ok(
    !/\{\{|\}\}/u.test(project.worldbookName),
    "the world name carries a macro; ST uses character_book.name as the world FILE name verbatim, so the macro " +
      "becomes literal text every import collides on",
  );
});

test("every book entry reaches the card's book once, with the book's own constant/keys/order", () => {
  const book = validateWorldBook(committedJson(project.worldbookSource));
  const card = committedJson(project.artifact) as {
    data: {
      character_book: {
        entries: readonly {
          comment: string;
          keys: readonly string[];
          constant: boolean;
          enabled: boolean;
          content: string;
        }[];
      };
    };
  };
  const entries = card.data.character_book.entries;
  assert.equal(entries.length, book.entries.length, "the card book and the world book carry different entry counts");
  const drifted: string[] = [];
  for (const [index, entry] of book.entries.entries()) {
    const projected = entries[index]!;
    if (projected.content !== entry.content) drifted.push(`${entry.entryId}: content`);
    if (projected.comment !== entry.title) drifted.push(`${entry.entryId}: title`);
    if (projected.constant !== (entry.constant === true)) drifted.push(`${entry.entryId}: constant`);
    if (projected.enabled !== (entry.enabled !== false)) drifted.push(`${entry.entryId}: enabled`);
    if (JSON.stringify(projected.keys) !== JSON.stringify(entry.keys ?? [])) drifted.push(`${entry.entryId}: keys`);
  }
  assert.deepEqual(drifted, [], "the card book disagrees with the book it is generated from");
});

test("the generated card imports back through this product's own decoder with the book intact", () => {
  const book = validateWorldBook(committedJson(project.worldbookSource));
  const preview = previewStCard(committedJson(project.artifact), "gamebuddy.companion.default");
  const imported = preview.worldBookCandidates;
  assert.equal(imported.length, book.entries.length, "an entry was lost on the way back in");
  const lost = preview.losses.filter((loss) => loss.field.startsWith("character_book."));
  assert.deepEqual(lost, [], `the generated card loses fields when this product imports it: ${JSON.stringify(lost)}`);
  assert.deepEqual(
    imported.map((entry) => ({ title: entry.title, constant: entry.constant === true, keys: entry.keys ?? [] })),
    book.entries.map((entry) => ({ title: entry.title, constant: entry.constant === true, keys: entry.keys ?? [] })),
    "the round trip changed an entry's title, always-on membership or trigger words",
  );
});

test("the flat artifact is a world-info file SillyTavern can read: one entry per uid, ST's own vocabulary", () => {
  const flat = committedJson(project.worldbookArtifact) as {
    entries: Record<string, Record<string, unknown>>;
    originalData?: { name?: string; entries?: readonly unknown[] };
  };
  const card = committedJson(project.artifact) as { data: { character_book: unknown } };
  assert.deepEqual(flat.originalData, card.data.character_book, "originalData is not the card's own book");
  const uids = Object.keys(flat.entries);
  assert.equal(
    uids.length,
    (flat.originalData?.entries ?? []).length,
    "the flat file and the book carry different counts",
  );
  for (const uid of uids) {
    const entry = flat.entries[uid]!;
    for (const required of [
      "uid",
      "key",
      "keysecondary",
      "comment",
      "content",
      "constant",
      "order",
      "position",
      "disable",
    ])
      assert.ok(entry[required] !== undefined, `flat entry ${uid} is missing ST's \`${required}\``);
    assert.equal(String(entry.uid), uid, "the entry's uid disagrees with the key it is filed under");
    const cardEntry = (flat.originalData?.entries ?? [])[Number(uid) - 1] as
      | { extensions?: { position?: number; depth?: number } }
      | undefined;
    const expectedPosition = cardEntry?.extensions?.position ?? 0;
    assert.equal(entry.position, expectedPosition, `the flat entry ${uid} position disagrees with character_book`);
    if (expectedPosition === 4) {
      assert.equal(entry.depth, cardEntry?.extensions?.depth ?? 0, `flat entry ${uid} depth disagrees`);
    }
  }
  assert.equal(flat.originalData?.name, project.worldbookName);
});
