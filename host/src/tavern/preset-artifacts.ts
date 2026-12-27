import type { WorldBook } from "../worldbook.js";
import { validateWorldBook } from "../worldbook.js";

/**
 * The reviewed preset's two Tavern artifacts, BUILT from one authored book.
 *
 * The SillyTavern documents under `ref/` describe exactly one arrangement for a character preset, and this module is
 * that arrangement: a character card's `character_book` is the world file EMBEDDED for transport
 * (`ref/external/SillyTavern/src/endpoints/characters.js` builds it from `extensions.world` at export time, and
 * `public/scripts/world-info.js` converts it back into a real world file at import time), never a second authored copy.
 * So the book is authored once (`worldbook.json`, the Host's own schema) and both artifacts are generated from it:
 *
 *   card.json                        the character card ST imports, with `data.character_book` embedded and
 *                                    `data.extensions.world` naming the world the book will become
 *   <worldbookName>.json             the same book in ST's flat world-info form, importable as a world file on its own
 *
 * WHICH FIELDS ARE AUTHORED AND WHICH ARE PROJECTED. The persona half of the card (`card-source.json`) carries every
 * spec field and no book; the book half comes from `worldbook.json` alone. Two fields exist only as a projection of the
 * book (they are derived here, never authored in `card-source.json`):
 *
 *   data.character_book              built from the book's entries, in the book's order
 *   data.extensions.world            the literal world name in `project.json`
 *
 * THE NAME IS LITERAL. ST takes `character_book.name` as the WORLD FILE NAME verbatim
 * (`world-info.js:5744` → `saveWorldInfo` → `sanitize-filename`, which keeps braces), so a macro there becomes a literal
 * `{{char}}` file every import collides on. The name a player sees in the World Info panel is `worldbookName`, and the
 * card points `extensions.world` at that same string, which is how ST links an imported character to its book.
 *
 * WHERE A SETTING LIVES. The CCv2 spec puts six fields on the entry (`keys`, `content`, `enabled`, `insertion_order`,
 * `constant`, `position`); ST keeps its own settings in `entry.extensions` and reads them ONLY from there
 * (`world-info.js:5626-5670` reads `extensions.position`, `extensions.selectiveLogic`, `extensions.case_sensitive` and
 * friends, while `entry.case_sensitive` is ignored). This module therefore writes ST settings into `extensions` and
 * never invents a top-level field for them: a field ST does not read is a dead field, and a dead field is a lie about
 * what the card says.
 */

/** The project file that says which artifacts exist and what the world is called. */
export type TavernPresetProject = Readonly<{
  form: "charactercard";
  worldbookName: string;
  worldbookDescription?: string;
  artifact: string;
  worldbookArtifact: string;
  cardSource: string;
  worldbookSource: string;
}>;

/** One `character_book` entry, under the CCv2 spec's own field names. */
export type CharacterBookEntry = Readonly<{
  id: number;
  keys: readonly string[];
  secondary_keys?: readonly string[];
  comment: string;
  content: string;
  constant: boolean;
  selective: boolean;
  insertion_order: number;
  enabled: boolean;
  position: "before_char" | "after_char";
  extensions: Readonly<Record<string, unknown>>;
}>;

export type CharacterBook = Readonly<{
  name: string;
  description?: string;
  scan_depth?: number;
  extensions: Readonly<Record<string, unknown>>;
  entries: readonly CharacterBookEntry[];
}>;

/** The card the preset ships: the authored `data` half plus the two book-derived fields. */
export type TavernCard = Readonly<{
  spec: string;
  spec_version: string;
  data: Readonly<Record<string, unknown>>;
}>;

/** One entry of ST's flat world-info file, in ST's own vocabulary (`key`, `order`, `disable`, …). */
export type FlatWorldInfoEntry = Readonly<Record<string, unknown>>;

export type FlatWorldBook = Readonly<{
  entries: Readonly<Record<string, FlatWorldInfoEntry>>;
  originalData: CharacterBook;
}>;

export type PresetArtifacts = Readonly<{ card: TavernCard; worldbook: FlatWorldBook }>;

/** ST's `world_info_position` enum (`public/scripts/world-info.js:855-864`). */
const ST_POSITION_BEFORE = 0;
const ST_POSITION_AFTER = 1;
const ST_POSITION_AT_DEPTH = 4;
/** ST's `world_info_logic.AND_ANY`, the documented default for `secondary_keys`. */
const ST_SELECTIVE_LOGIC_AND_ANY = 0;
/** ST's `DEFAULT_DEPTH` (`public/scripts/world-info.js:96`). */
const ST_DEFAULT_DEPTH = 4;
/** ST's `DEFAULT_WEIGHT`, the group weight an entry carries when it declares none. */
const ST_DEFAULT_WEIGHT = 100;

/** ST's defaults for every field a world-info entry carries that this product has no fact about. */
const FLAT_ENTRY_DEFAULTS = Object.freeze({
  vectorized: false,
  addMemo: true,
  ignoreBudget: false,
  excludeRecursion: false,
  preventRecursion: false,
  matchPersonaDescription: false,
  matchCharacterDescription: false,
  matchCharacterPersonality: false,
  matchCharacterDepthPrompt: false,
  matchScenario: false,
  matchCreatorNotes: false,
  delayUntilRecursion: 0,
  probability: 100,
  useProbability: true,
  depth: ST_DEFAULT_DEPTH,
  outletName: "",
  group: "",
  groupOverride: false,
  groupWeight: ST_DEFAULT_WEIGHT,
  scanDepth: null,
  caseSensitive: null,
  matchWholeWords: null,
  useGroupScoring: null,
  automationId: "",
  role: 0,
  sticky: null,
  cooldown: null,
  delay: null,
  triggers: [],
}) satisfies Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedName(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 256)
    throw new Error(`invalid_preset_project:${field}`);
  return value;
}

/**
 * The project file, refused rather than defaulted: a missing world name would silently become `undefined` in the card's
 * `extensions.world`, and ST would then import an embedded book that no character points at.
 */
export function validatePresetProject(value: unknown): TavernPresetProject {
  if (!isRecord(value) || value.form !== "charactercard") throw new Error("invalid_preset_project:form");
  const worldbookName = boundedName(value.worldbookName, "worldbookName");
  const description = value.worldbookDescription;
  if (description !== undefined && (typeof description !== "string" || description.length > 1_024))
    throw new Error("invalid_preset_project:worldbookDescription");
  return Object.freeze({
    form: "charactercard",
    worldbookName,
    ...(description === undefined ? {} : { worldbookDescription: description }),
    artifact: boundedName(value.artifact, "artifact"),
    worldbookArtifact: boundedName(value.worldbookArtifact, "worldbookArtifact"),
    cardSource: boundedName(value.cardSource, "cardSource"),
    worldbookSource: boundedName(value.worldbookSource, "worldbookSource"),
  });
}

/**
 * The authored card half. A `character_book` here is refused outright: the whole point of the generation is that the book
 * has one authority, and a card source that also carries one is the duplicate this module exists to delete.
 */
export function validateCardSource(
  value: unknown,
): Readonly<{ spec: string; spec_version: string; data: Readonly<Record<string, unknown>> }> {
  if (!isRecord(value) || !isRecord(value.data)) throw new Error("invalid_card_source:data");
  const { spec, spec_version: specVersion } = value;
  if (typeof spec !== "string" || !spec.startsWith("chara_card_v")) throw new Error("invalid_card_source:spec");
  if (typeof specVersion !== "string" || specVersion.trim() === "") throw new Error("invalid_card_source:spec_version");
  const data = value.data;
  if (data.character_book !== undefined) throw new Error("invalid_card_source:character_book_is_generated");
  const extensions = data.extensions;
  if (extensions !== undefined && !isRecord(extensions)) throw new Error("invalid_card_source:extensions");
  if (isRecord(extensions) && extensions.world !== undefined) throw new Error("invalid_card_source:world_is_generated");
  if (typeof data.name !== "string" || data.name.trim() === "") throw new Error("invalid_card_source:name");
  return Object.freeze({ spec, spec_version: specVersion, data });
}

/**
 * The book as the card embeds it.
 *
 * `insertion_order` is the entry's POSITION IN THE BOOK, because the book is an ordered list and ST orders entries by
 * this number; deriving it from the list means the card can never disagree with the book about order. `constant` and
 * `enabled` are booleans in both schemas, so they are copied rather than defaulted, and `position` is the one placement
 * this product has: every entry joins the book's single background block, which ST calls `before_char`.
 */
export function buildCharacterBook(project: TavernPresetProject, book: WorldBook): CharacterBook {
  const validated = validateWorldBook(book);
  const entries = validated.entries.map((entry, index) => {
    const secondaryKeys = entry.secondaryKeys ?? [];
    const selectiveLogic = entry.selectiveLogic;
    const position = entry.position === "after_char" || entry.position === "at_depth" ? "after_char" : "before_char";
    const stPosition =
      entry.position === "at_depth"
        ? ST_POSITION_AT_DEPTH
        : entry.position === "after_char"
          ? ST_POSITION_AFTER
          : ST_POSITION_BEFORE;
    const depth = entry.position === "at_depth" ? (entry.depth ?? 0) : undefined;
    return Object.freeze({
      id: index + 1,
      keys: Object.freeze([...(entry.keys ?? [])]),
      ...(secondaryKeys.length === 0 ? {} : { secondary_keys: Object.freeze([...secondaryKeys]) }),
      comment: entry.title,
      content: entry.content,
      constant: entry.constant === true,
      selective: secondaryKeys.length > 0,
      insertion_order: index + 1,
      enabled: entry.enabled !== false,
      position: position as "before_char" | "after_char",
      extensions: Object.freeze({
        position: stPosition,
        ...(depth === undefined ? {} : { depth }),
        ...(selectiveLogic === undefined || secondaryKeys.length === 0 ? {} : { selectiveLogic }),
      }),
    });
  });
  return Object.freeze({
    name: project.worldbookName,
    ...(project.worldbookDescription === undefined ? {} : { description: project.worldbookDescription }),
    ...(validated.scanDepth === undefined ? {} : { scan_depth: validated.scanDepth }),
    extensions: Object.freeze({}),
    entries: Object.freeze(entries),
  });
}

/**
 * The card: authored fields, then the two book-derived ones.
 *
 * `extensions.world` is assigned AFTER the authored extensions so a card still carries the product's own
 * `gamebuddy` subtree, and so the world name cannot be shadowed by an authored key of the same name (the card source
 * validator refuses one, and this assignment is the second half of that guarantee).
 */
export function buildCard(project: TavernPresetProject, cardSource: unknown, book: WorldBook): TavernCard {
  const source = validateCardSource(cardSource);
  const extensions = isRecord(source.data.extensions) ? source.data.extensions : {};
  return Object.freeze({
    spec: source.spec,
    spec_version: source.spec_version,
    data: Object.freeze({
      ...source.data,
      extensions: Object.freeze({ ...extensions, world: project.worldbookName }),
      character_book: buildCharacterBook(project, book),
    }),
  });
}

/**
 * The same book in ST's flat world-info form: one `entries` object keyed by uid, in ST's own field names.
 *
 * This is the shape `convertCharacterBook` produces when ST imports an embedded book
 * (`ref/external/SillyTavern/public/scripts/world-info.js:5617-5674`): ST's entry template defaults, overridden by the
 * fields the card actually declared, plus the card book itself kept as `originalData` so a later export can round-trip
 * the bytes it came from. Writing ST's own import result - rather than a hand-picked subset - is what makes the artifact
 * readable by ST without a converter of its own.
 */
export function buildFlatWorldBook(characterBook: CharacterBook): FlatWorldBook {
  const entries: Record<string, FlatWorldInfoEntry> = {};
  characterBook.entries.forEach((entry, index) => {
    const uid = entry.id ?? index;
    const selectiveLogic = entry.extensions.selectiveLogic;
    const stPosition =
      typeof entry.extensions.position === "number"
        ? entry.extensions.position
        : entry.position === "after_char"
          ? ST_POSITION_AFTER
          : ST_POSITION_BEFORE;
    const stDepth = typeof entry.extensions.depth === "number" ? entry.extensions.depth : ST_DEFAULT_DEPTH;
    entries[String(uid)] = Object.freeze({
      ...FLAT_ENTRY_DEFAULTS,
      uid,
      key: Object.freeze([...entry.keys]),
      keysecondary: Object.freeze([...(entry.secondary_keys ?? [])]),
      comment: entry.comment,
      content: entry.content,
      constant: entry.constant,
      selective: entry.selective,
      selectiveLogic: typeof selectiveLogic === "number" ? selectiveLogic : ST_SELECTIVE_LOGIC_AND_ANY,
      order: entry.insertion_order,
      position: stPosition,
      depth: stDepth,
      disable: !entry.enabled,
      extensions: Object.freeze({}),
    });
  });
  return Object.freeze({ entries: Object.freeze(entries), originalData: characterBook });
}

export function buildPresetArtifacts(
  project: TavernPresetProject,
  cardSource: unknown,
  book: WorldBook,
): PresetArtifacts {
  const card = buildCard(project, cardSource, book);
  const characterBook = card.data.character_book as CharacterBook;
  return Object.freeze({ card, worldbook: buildFlatWorldBook(characterBook) });
}

export type SurfacePresetProjectionSpec = Readonly<{
  surface: "chat" | "game";
  name: string;
  description: string;
  presencePenalty: number;
}>;

/**
 * Projects one surface-specific SillyTavern preset (`amber-chat.json` or `amber-game.json`) from the single
 * authored master preset (`default-companion/preset-master.json`), collapsing `shared + <surface>` entries into
 * `main` and `jailbreak` so every surface consumer and live-run gate reads one single-source projection.
 */
export function buildSurfacePresetProjection(
  master: Readonly<Record<string, unknown>>,
  spec: SurfacePresetProjectionSpec,
): Readonly<Record<string, unknown>> {
  const promptsRaw = Array.isArray(master.prompts) ? (master.prompts as Readonly<Record<string, unknown>>[]) : [];
  const byId = new Map(
    promptsRaw
      .filter((entry) => typeof entry.identifier === "string")
      .map((entry) => [entry.identifier as string, entry]),
  );
  const conductId = spec.surface === "game" ? "game_conduct" : "chat_conduct";
  const tailId = spec.surface === "game" ? "game_tail" : "chat_tail";
  const joinContent = (ids: readonly string[]): string =>
    ids
      .map((id) => {
        const entry = byId.get(id);
        return entry !== undefined && entry.enabled !== false ? entry.content : undefined;
      })
      .filter((text): text is string => typeof text === "string" && text.trim().length > 0)
      .join("\n\n");

  const prompts: Readonly<Record<string, unknown>>[] = [];
  for (const entry of promptsRaw) {
    const id = entry.identifier;
    if (typeof id !== "string") continue;
    const surfaceTag = entry.gamebuddy_surface;
    if (surfaceTag === "chat" || surfaceTag === "game") continue;
    const clean = { ...entry };
    delete clean.gamebuddy_surface;
    if (id === "main") {
      prompts.push(
        Object.freeze({
          ...clean,
          name: spec.surface === "game" ? "Main Prompt（星露谷具身伴侣）" : "Main Prompt（系统总纲与具身角色扮演框架）",
          content: joinContent(["main", conductId]),
        }),
      );
      continue;
    }
    if (id === "jailbreak") {
      prompts.push(
        Object.freeze({
          ...clean,
          name:
            spec.surface === "game"
              ? "Post-History Instructions（农田即时反应）"
              : "Post-History Instructions（尾部即时决策与截断）",
          content: joinContent(["jailbreak", tailId]),
        }),
      );
      continue;
    }
    prompts.push(Object.freeze(clean));
  }

  const keptIds = new Set(prompts.map((entry) => entry.identifier as string));
  const promptOrderRaw = Array.isArray(master.prompt_order)
    ? (master.prompt_order as Readonly<{ character_id: unknown; order?: unknown[] }>[])
    : [];
  const prompt_order = promptOrderRaw.map((group) =>
    Object.freeze({
      ...group,
      order: Array.isArray(group.order)
        ? group.order.filter(
            (row) => isRecord(row) && typeof row.identifier === "string" && keptIds.has(row.identifier),
          )
        : [],
    }),
  );

  return Object.freeze({
    ...master,
    name: spec.name,
    description: spec.description,
    presence_penalty: spec.presencePenalty,
    prompts: Object.freeze(prompts),
    prompt_order: Object.freeze(prompt_order),
  });
}

/** The bytes an artifact is written with: the repository's two-space JSON and one trailing newline. */
export function renderArtifact(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
