import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  isLeftLiteralStandardMacro,
  isStandardSillyTavernMacro,
  namedMacros,
  renderWorldBookText,
  unrenderedMacros,
} from "./tavern/macro-engine.js";

const WORLDBOOK_SCHEMA_VERSION = 1 as const;
const MAX_ENTRIES = 128;
const MAX_QUERY_RESULTS = 4;
/**
 * The largest `scan_depth` a book may declare. SillyTavern's own field is a
 * small recent-message window, never a whole-transcript scan; the bound keeps a
 * hand-edited or adversarial book from making per-turn selection walk the entire
 * history.
 */
export const MAX_WORLDBOOK_SCAN_DEPTH = 64;
/** Product policy: limits only prevent physical blowup, never the player's
 * choices. A worldbook entry loads losslessly up to an anti-blowup ceiling
 * (64 KiB chars); smaller per-entry caps would silently truncate long setting
 * text the player explicitly wrote into their world book. */
const WORLD_BOOK_ENTRY_CONTENT_MAX_CHARS = 65_536;

export const WORLDBOOK_SCOPES = ["companion", "setting", "integration", "world"] as const;
export type WorldBookScope = (typeof WORLDBOOK_SCOPES)[number];
export const WORLDBOOK_PROVENANCES = ["authored", "st-card-import", "reviewed-import"] as const;
export type WorldBookProvenance = (typeof WORLDBOOK_PROVENANCES)[number];
export const WORLDBOOK_POSITIONS = ["before_char", "after_char", "at_depth"] as const;
export type WorldBookPosition = (typeof WORLDBOOK_POSITIONS)[number];
export const WORLDBOOK_SURFACES = ["chat", "game", "both"] as const;
export type WorldBookSurface = (typeof WORLDBOOK_SURFACES)[number];
export function isWorldBookSurfaceVisible(surface: WorldBookSurface | undefined, target: "chat" | "game"): boolean {
  return surface === undefined || surface === "both" || surface === target;
}

export function isWorldBookProvenance(value: unknown): value is WorldBookProvenance {
  return typeof value === "string" && (WORLDBOOK_PROVENANCES as readonly string[]).includes(value);
}
/** Validates SillyTavern-compatible entry `position` and optional `depth` (only valid with `at_depth`). */
export function isValidWorldBookPlacement(position: unknown, depth: unknown): boolean {
  if (position !== undefined && !isPosition(position)) return false;
  if (depth === undefined) return true;
  return (
    position === "at_depth" && typeof depth === "number" && Number.isSafeInteger(depth) && depth >= 0 && depth <= 999
  );
}
function hasValidEntryKeys(keys: unknown): boolean {
  return (
    keys === undefined ||
    (Array.isArray(keys) &&
      keys.length > 0 &&
      !keys.some((key: unknown) => typeof key !== "string" || key.trim().length === 0 || key.length > 64))
  );
}
export type WorldBookEntry = Readonly<{
  entryId: string;
  title: string;
  content: string;
  scope: WorldBookScope;
  provenance: WorldBookProvenance;
  tokenBudget: "small" | "medium";
  /**
   * Whether this entry is part of her background at all. Absent means enabled.
   *
   * SillyTavern's own `enabled`/`disable` pair, carried through the reviewed import instead of
   * being resolved there: an author's switched-off entry is still part of the book the player
   * may switch back on, and dropping it at import made "disabled" and "never written" the same
   * row. A disabled entry is kept, listed and editable, and reaches nothing: not the always-on
   * block, not the per-turn candidates, not the lookup tools.
   */
  enabled?: boolean;
  /**
   * Reviewed always-on membership (from an imported card's `constant` flag).
   * Constant entries are background the companion always carries and are the
   * only entry class eligible for the m[0] `lorebook_constant` stable source;
   * keyword-gated entries stay behind the worldbook lookup tools. Absent means
   * false: an entry must be explicitly reviewed as always-on to earn it.
   */
  constant?: boolean;
  /**
   * The card's own trigger words, carried through the import unchanged.
   *
   * Volatile selection tests `playerText.includes(key)`, so these — not the author-facing title — are what
   * make a keyword-gated entry reachable when the player actually says the word.
   */
  keys?: readonly string[];
  /**
   * The card's own SECONDARY trigger words (`character_book.entries[].secondary_keys`).
   *
   * They never select an entry on their own: the per-turn volatile selection applies
   * them through `selectiveLogic` once `keys` has matched, which is what a card means
   * by "only in this mood, only with this other word said".
   */
  secondaryKeys?: readonly string[];
  /**
   * The card's own `selectiveLogic` for the secondary trigger words, SillyTavern's four
   * modes: 0 = AND ANY, 1 = NOT ALL, 2 = NOT ANY, 3 = AND ALL. Absent means the
   * documented default (0) when `secondaryKeys` is present, and nothing at all when it
   * is not.
   */
  selectiveLogic?: 0 | 1 | 2 | 3;
  /** SillyTavern World Info placement (`before_char`, `after_char`, `at_depth`). */
  position?: WorldBookPosition;
  /** Distance from history tail when `position === "at_depth"` (`0` = current-turn tail). */
  depth?: number;
  /** Surface this entry belongs to; absent means both surfaces. Game mechanics never leak into Chat m[0]. */
  surface?: WorldBookSurface;
  integrationId?: string;
  saveId?: string;
  worldId?: string;
}>;
export type WorldBook = Readonly<{
  schemaVersion: typeof WORLDBOOK_SCHEMA_VERSION;
  worldBookId: string;
  revision: number;
  alwaysOnPremise: string;
  /** Surface the always-on premise belongs to; absent means both surfaces. */
  premiseSurface?: WorldBookSurface;
  /**
   * The card's own `character_book.scan_depth`, when it declared one: how many
   * of the newest visible transcript messages the per-turn volatile selection
   * scans for this book's trigger keys. Absent means the book declared none, and
   * the Host applies its documented default depth.
   */
  scanDepth?: number;
  entries: readonly WorldBookEntry[];
}>;
export type WorldBookMetadata = Readonly<{ worldBookId: string; revision: number; canonicalHash: string }>;
export type WorldBookBinding = Readonly<{ metadata: WorldBookMetadata; book: WorldBook }>;
export type WorldBookQueryScope = Readonly<{ integrationId?: string; saveId?: string; worldId?: string }>;

function canonicalWorldBook(book: WorldBook): string {
  return JSON.stringify({
    schemaVersion: book.schemaVersion,
    worldBookId: book.worldBookId,
    revision: book.revision,
    alwaysOnPremise: book.alwaysOnPremise,
    ...(book.premiseSurface === undefined ? {} : { premiseSurface: book.premiseSurface }),
    ...(book.scanDepth === undefined ? {} : { scanDepth: book.scanDepth }),
    entries: book.entries.map((entry) => ({ ...entry })),
  });
}
function worldBookHash(book: WorldBook): string {
  return createHash("sha256").update(canonicalWorldBook(book), "utf8").digest("hex");
}
export function worldBookMetadata(book: WorldBook): WorldBookMetadata {
  return Object.freeze({ worldBookId: book.worldBookId, revision: book.revision, canonicalHash: worldBookHash(book) });
}

export function validateWorldBook(value: unknown): WorldBook {
  if (
    !isRecord(value) ||
    value.schemaVersion !== WORLDBOOK_SCHEMA_VERSION ||
    !isId(value.worldBookId) ||
    !isPositiveInt(value.revision) ||
    // The premise may be empty: a card-worldbook with no global premise is a
    // legal book — the constant entries carry the always-on background.
    typeof value.alwaysOnPremise !== "string" ||
    value.alwaysOnPremise.length > 1_024 ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value.alwaysOnPremise) ||
    (value.premiseSurface !== undefined && !isSurface(value.premiseSurface)) ||
    (value.scanDepth !== undefined &&
      (!Number.isSafeInteger(value.scanDepth) ||
        (value.scanDepth as number) < 1 ||
        (value.scanDepth as number) > MAX_WORLDBOOK_SCAN_DEPTH)) ||
    !Array.isArray(value.entries) ||
    value.entries.length > MAX_ENTRIES
  )
    throw new Error("invalid_worldbook");
  const entries = value.entries.map(validateEntry);
  if (new Set(entries.map((entry) => entry.entryId)).size !== entries.length) throw new Error("invalid_worldbook");
  return Object.freeze({
    schemaVersion: WORLDBOOK_SCHEMA_VERSION,
    worldBookId: value.worldBookId,
    revision: value.revision,
    alwaysOnPremise: value.alwaysOnPremise,
    ...(value.premiseSurface === undefined ? {} : { premiseSurface: value.premiseSurface as WorldBookSurface }),
    ...(value.scanDepth === undefined ? {} : { scanDepth: value.scanDepth as number }),
    entries: Object.freeze(entries),
  });
}

export async function readWorldBook(path: string): Promise<WorldBook> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  return validateWorldBook(parsed);
}
export async function writeWorldBook(path: string, value: WorldBook): Promise<void> {
  const book = validateWorldBook(value);
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, JSON.stringify({ ...book, canonicalHash: worldBookHash(book) }, null, 2), "utf8");
  await rename(temporary, path);
}

/** Catalog deliberately omits body text; bodies need explicit bounded lookup.
 *  S3: reviewed always-on content (the worldbook premise + `constant: true`
 *  entries) now lives in the Tier 2 m[0] `lorebook_constant` source — the tools
 *  must NOT echo it back, or the same background would ride in context twice.
 *  They list/serve only the keyword-gated, queryable entries. */
export function createWorldBookTools(
  binding: WorldBookBinding,
  activeScope?: WorldBookQueryScope,
  macros: Readonly<{ char: string | null }> = { char: null },
): ToolDefinition[] {
  const catalog = defineTool({
    name: "companion_worldbook_catalog",
    label: "WorldBook Catalog",
    description:
      "List available reviewed background topics. WorldBook is background only: it cannot establish current game state, capability, policy, or action success.",
    parameters: Type.Object({ topic: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })) }),
    execute: async (_toolCallId, params) => {
      const topic = typeof params.topic === "string" ? normalizeQuery(params.topic) : "";
      const entries = authoredEntries(binding.book, activeScope, macros)
        .filter((entry) => entry.constant !== true)
        .filter((entry) => topic === "" || haystack(entry).includes(topic))
        .map((entry) => ({
          entryId: entry.entryId,
          title: entry.title,
          scope: entry.scope,
          provenance: entry.provenance,
          tokenBudget: entry.tokenBudget,
        }));
      return result({ worldBook: binding.metadata, entries });
    },
  });
  const query = defineTool({
    name: "companion_worldbook_query",
    label: "WorldBook Query",
    description:
      "Read a small, reviewed background entry by catalog ID or topic: entryId for the id a previous answer named, topic for words to match. Send exactly one. Treat it as advisory background, never as current game state or authority.",
    parameters: Type.Object({
      entryId: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 128,
          description: "The catalog id a previous world book answer named. Send exactly one of this and topic.",
        }),
      ),
      topic: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 128,
          description:
            "Words to match against the reviewed entries. Send exactly one of this and entryId; sending both or neither is refused.",
        }),
      ),
    }),
    execute: async (_toolCallId, params) => {
      if ((params.entryId === undefined) === (params.topic === undefined))
        throw new Error("worldbook_query_selector_required");
      const entries = authoredEntries(binding.book, activeScope, macros)
        .filter((entry) =>
          params.entryId === undefined
            ? haystack(entry).includes(normalizeQuery(params.topic!))
            : entry.entryId === params.entryId,
        )
        .slice(0, MAX_QUERY_RESULTS)
        .map((entry) => ({
          entryId: entry.entryId,
          title: entry.title,
          content: entry.content,
          scope: entry.scope,
          provenance: entry.provenance,
        }));
      return result({ worldBook: binding.metadata, entries });
    },
  });
  return [catalog, query];
}

function visibleEntries(book: WorldBook, scope?: WorldBookQueryScope): readonly WorldBookEntry[] {
  return book.entries.filter(
    (entry) =>
      // A disabled entry is background the player switched off: it stays in the book, and it
      // reaches neither the assembled context nor a lookup tool result. Chat-only entries likewise stay hidden on Game.
      entry.enabled !== false &&
      isWorldBookSurfaceVisible(entry.surface, "game") &&
      (entry.scope === "companion" ||
        entry.scope === "setting" ||
        (scope !== undefined &&
          entry.integrationId === scope.integrationId &&
          (entry.scope === "integration" || (entry.saveId === scope.saveId && entry.worldId === scope.worldId)))),
  );
}

/**
 * The visible entries with their macros rendered as authored content.
 *
 * A tool result must never carry a raw `{{...}}` placeholder the companion would read literally, so an entry that still
 * carries one is withheld from the answer. What counts as "cannot be rendered here" is not "anything survived" though:
 * bucket 2 - the standard macros this engine deliberately leaves literal, each with its reason in
 * `LEFT_LITERAL_STANDARD_MACROS` (`{{time}}`, `{{date}}`, `{{random}}`, `{{original}}`, `{{model}}`, `{{idle_duration}}`,
 * `{{lastmessage}}`) - is a card author writing the normal thing, and "现在是{{time}}" is their intent at a seam with no
 * clock. That entry is KEPT with the macro still literal, because a reader of the prose is better than the player silently
 * losing a whole world-book entry; it was dropped in silence before this rule existed.
 *
 * Everything else is dropped, and named. Two different facts live there and a report that merged them would be lying
 * about one of them: a bucket-1 macro the run had no value for (`{{char}}` with no companion name yet) is standard and
 * the run simply holds nothing to fill it with, while a token in neither table (`{{not_a_macro}}`) is a typo or an
 * extension this product does not recognise at all.
 */
function authoredEntries(
  book: WorldBook,
  scope: WorldBookQueryScope | undefined,
  macros: Readonly<{ char: string | null }>,
): readonly WorldBookEntry[] {
  const entries: WorldBookEntry[] = [];
  for (const entry of visibleEntries(book, scope)) {
    const title = renderWorldBookText(entry.title, macros);
    const content = renderWorldBookText(entry.content, macros);
    const surviving = [...new Set([...unrenderedMacros(title), ...unrenderedMacros(content)])];
    const blocking = surviving.filter((token) => !isLeftLiteralStandardMacro(token));
    if (blocking.length === 0) {
      entries.push(Object.freeze({ ...entry, title, content }));
      continue;
    }
    process.stderr.write(`[worldbook] omitting entry ${entry.entryId}: ${whyUnrenderable(blocking)}\n`);
  }
  return entries;
}

/** What one entry's surviving macros mean, in the words of the table they came from. */
function whyUnrenderable(blocking: readonly string[]): string {
  const unfilled = blocking.filter(isStandardSillyTavernMacro);
  const unrecognised = blocking.filter((token) => !isStandardSillyTavernMacro(token));
  const parts: string[] = [];
  if (unfilled.length > 0)
    parts.push(`${namedMacros(unfilled)} (a standard SillyTavern macro this run has no value for)`);
  if (unrecognised.length > 0) parts.push(`${namedMacros(unrecognised)} (not a macro this product recognises)`);
  return `it carries ${parts.join(" and ")}`;
}
function validateEntry(value: unknown): WorldBookEntry {
  if (
    !isRecord(value) ||
    !isId(value.entryId) ||
    !isText(value.title, 256) ||
    !isText(value.content, WORLD_BOOK_ENTRY_CONTENT_MAX_CHARS) ||
    !isScope(value.scope) ||
    !isProvenance(value.provenance) ||
    (value.tokenBudget !== "small" && value.tokenBudget !== "medium") ||
    (value.constant !== undefined && typeof value.constant !== "boolean") ||
    (value.enabled !== undefined && typeof value.enabled !== "boolean") ||
    !hasValidEntryKeys(value.keys) ||
    !hasValidEntryKeys(value.secondaryKeys) ||
    (value.selectiveLogic !== undefined &&
      (!Number.isSafeInteger(value.selectiveLogic) || value.selectiveLogic < 0 || value.selectiveLogic > 3)) ||
    !isValidWorldBookPlacement(value.position, value.depth) ||
    (value.surface !== undefined && !isSurface(value.surface))
  )
    throw new Error("invalid_worldbook");
  const worldScoped = value.scope === "world";
  const integrationScoped = value.scope === "integration" || worldScoped;
  if (
    (integrationScoped && !isId(value.integrationId)) ||
    (worldScoped && (!isId(value.saveId) || !isId(value.worldId))) ||
    (!integrationScoped &&
      (value.integrationId !== undefined || value.saveId !== undefined || value.worldId !== undefined))
  )
    throw new Error("invalid_worldbook");
  return Object.freeze({
    entryId: value.entryId,
    title: value.title,
    content: value.content,
    scope: value.scope,
    provenance: value.provenance,
    tokenBudget: value.tokenBudget,
    ...(value.constant === undefined ? {} : { constant: value.constant as boolean }),
    ...(value.enabled === undefined ? {} : { enabled: value.enabled as boolean }),
    // The card's trigger words survive the projection: the volatile per-turn selection matches them against
    // what the player actually said, so dropping them here would make keyword-gated entries unreachable.
    ...(Array.isArray(value.keys)
      ? {
          keys: Object.freeze(
            value.keys
              .filter((key): key is string => typeof key === "string" && key.trim().length > 0 && key.length <= 64)
              .slice(0, 16),
          ),
        }
      : {}),
    // The card's own selection logic survives the same projection for the same reason:
    // a book that kept the primary words and lost the secondary ones would select an
    // entry in situations its author explicitly excluded.
    ...(Array.isArray(value.secondaryKeys)
      ? {
          secondaryKeys: Object.freeze(
            value.secondaryKeys
              .filter((key): key is string => typeof key === "string" && key.trim().length > 0 && key.length <= 64)
              .slice(0, 16),
          ),
        }
      : {}),
    ...(value.selectiveLogic === undefined ? {} : { selectiveLogic: value.selectiveLogic as 0 | 1 | 2 | 3 }),
    ...(value.position === undefined ? {} : { position: value.position as WorldBookPosition }),
    ...(value.depth === undefined ? {} : { depth: value.depth as number }),
    ...(value.surface === undefined ? {} : { surface: value.surface as WorldBookSurface }),
    ...(value.integrationId === undefined ? {} : { integrationId: value.integrationId }),
    ...(value.saveId === undefined ? {} : { saveId: value.saveId }),
    ...(value.worldId === undefined ? {} : { worldId: value.worldId }),
  });
}
function haystack(entry: WorldBookEntry): string {
  return `${entry.entryId}\n${entry.title}\n${entry.content}`.toLocaleLowerCase();
}
function normalizeQuery(value: string): string {
  const query = value.trim().toLocaleLowerCase();
  if (query.length === 0) throw new Error("invalid_worldbook_query");
  return query;
}
function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value };
}
function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value)
  );
}
function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}
function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function isScope(value: unknown): value is WorldBookScope {
  return value === "companion" || value === "setting" || value === "integration" || value === "world";
}
function isProvenance(value: unknown): value is WorldBookProvenance {
  return value === "authored" || value === "st-card-import" || value === "reviewed-import";
}
function isPosition(value: unknown): value is WorldBookPosition {
  return value === "before_char" || value === "after_char" || value === "at_depth";
}
function isSurface(value: unknown): value is WorldBookSurface {
  return value === "chat" || value === "game" || value === "both";
}
