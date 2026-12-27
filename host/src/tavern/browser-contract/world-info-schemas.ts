import { Type } from "typebox";
import { ST_CARD_DECODER_LIMITS_V1 } from "../compatibility-manifest.v1.js";
import { ApiVersion, OpaqueHandle, PositiveGeneration, strictObject } from "./schema-primitives.js";

/**
 * Exact bind/unbind command. `expectedRevision` and `sourceHandle` are the
 * opaque handles from the last validated state projection; a raw title,
 * timestamp, storage handle or canonical hash is never expressible here.
 */
export const SetWorldInfoBindingCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: OpaqueHandle,
  sourceHandle: Type.Union([OpaqueHandle, Type.Null()]),
});
/**
 * One authored entry of a managed World Info item. `scope`, the entry's own trigger words and the
 * always-on flag are the entry's facts; nothing durable about the library (storage handle, path,
 * canonical hash) is expressible here.
 *
 * `enabled` is optional for the same reason `constant` is: the library stores the flag only when it is
 * `false` (absent means enabled), and both the authored command and the `world-info.detail` reply carry
 * the stored entry whole. Declaring it here is what makes a switched-off entry readable at all - an
 * undeclared key on a `strictObject` refuses the reply of any item that holds one, and refuses every
 * create and edit the panel sends, because the panel names the switch on every entry.
 */
export const WorldInfoEntryV1Schema = strictObject({
  scope: Type.Union([Type.Literal("companion"), Type.Literal("setting")]),
  publicTitle: Type.String({ minLength: 1, maxLength: 128 }),
  summary: Type.String({ minLength: 1, maxLength: 4_000 }),
  keys: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, maxItems: 128 })),
  secondaryKeys: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, maxItems: 128 }),
  ),
  selectiveLogic: Type.Optional(Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)])),
  constant: Type.Optional(Type.Boolean()),
  enabled: Type.Optional(Type.Boolean()),
});
/**
 * One library item's own content at one exact revision: what `world-info.detail` returns and what
 * `world-info.create`/`update` carry. `revision` is the library's own optimistic revision - an
 * integer the library mints - because an edit CASes on it directly; the opaque projection handle
 * that guards *which* library the browser is looking at travels separately, on the command.
 *
 * `entries` is deliberately uncapped. The managed store bounds an item by its own revision
 * envelope, and a smaller contract cap would refuse an artifact the library legitimately holds -
 * the same reason `MemoryReadV1.memories` carries no cap.
 */
export const WorldInfoItemV1Schema = strictObject({
  revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  publicTitle: Type.String({ minLength: 1, maxLength: 128 }),
  summary: Type.String({ minLength: 1, maxLength: 4_000 }),
  entries: Type.Array(WorldInfoEntryV1Schema),
});
/**
 * `world-info.detail`'s addressing command: the exact opaque library projection the browser last
 * read, plus one item's opaque handle inside it. A raw title, a storage revision number or a
 * handle from any other projection is never expressible.
 */
export const WorldInfoItemCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: OpaqueHandle,
  itemHandle: OpaqueHandle,
});
/**
 * `world-info.create`: the new item's content, addressed in the exact opaque projection the browser
 * read. The library refuses a title an item already carries and reports `world_info_already_exists`.
 */
export const WorldInfoCreateCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: OpaqueHandle,
  item: strictObject({
    publicTitle: Type.String({ minLength: 1, maxLength: 128 }),
    summary: Type.String({ minLength: 1, maxLength: 4_000 }),
    entries: Type.Array(WorldInfoEntryV1Schema),
  }),
});
/**
 * `world-info.update`: one item's new content. The top-level `expectedRevision` is the opaque
 * projection handle; `item.expectedRevision` is the library's own revision the edit CASes on, so a
 * stale edit is refused with `world_info_revision_conflict` rather than overwriting a newer one.
 */
export const WorldInfoUpdateCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: OpaqueHandle,
  itemHandle: OpaqueHandle,
  item: strictObject({
    publicTitle: Type.String({ minLength: 1, maxLength: 128 }),
    summary: Type.String({ minLength: 1, maxLength: 4_000 }),
    entries: Type.Array(WorldInfoEntryV1Schema),
    expectedRevision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  }),
});
/**
 * `world-info.import`: one external SillyTavern/Chub lorebook file, carried whole.
 *
 * The file is the player's own artifact, so its interior is the importer's business, not this
 * contract's: `lorebook` admits any JSON object and the managed library's one importer
 * (`tavern-lorebook-importer.ts`) decides what each entry becomes. Writing that translation a
 * second time as a wire schema is exactly what left this capability with no player path - the
 * authored `world-info.create` shape refuses every real lorebook file, so the importer could only
 * be reached from a test.
 */
export const WorldInfoImportCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  selectionGeneration: PositiveGeneration,
  expectedRevision: OpaqueHandle,
  lorebook: Type.Object({}, { additionalProperties: true }),
});
/**
 * The import route's request-body ceiling. A lorebook is one JSON file, so the card JSON input
 * ceiling (`ST_CARD_DECODER_LIMITS_V1.inputBytesJson`, 2 MiB) is the right magnitude - a bound that
 * refuses every real lorebook (the dispatcher's generic 24 KiB body) makes the route a dead end,
 * and one with no bound is not a contract. The margin covers the JSON envelope's field names; the
 * file's own content is bounded by the strict JSON reader behind the importer.
 */
export const MAX_WORLD_INFO_IMPORT_BODY_BYTES = ST_CARD_DECODER_LIMITS_V1.inputBytesJson + 8_192;

/**
 * The external lorebook shape `world-info.export` writes and `world-info.import` reads back.
 *
 * The format is named because a file is the one artifact that leaves this product: the player
 * needs to know what they are holding, and a reader other than this one needs a fact to key on.
 */
export const TAVERN_LOREBOOK_EXPORT_FORMAT = "sillytavern-lorebook/v1" as const;
/**
 * `world-info.export`: one library item as an external lorebook file.
 *
 * `document` is the file itself - the Host's own bytes, in the flat SillyTavern shape its own
 * importer reads - so the browser saves exactly what the Host exported and never re-serializes a
 * book it did not author. `entryCount` is the number of entries the document carries, so the
 * surface can say what it saved without parsing the file.
 *
 * `document` carries no ceiling on purpose, for the reason `ProfileBackupExportV1` does not: the
 * library's own revision envelope bounds an item, and a contract bound below it would refuse to
 * export a book the player legally holds - exactly when they wanted a copy most.
 */
export const WorldInfoExportV1Schema = strictObject({
  apiVersion: ApiVersion,
  format: Type.Literal(TAVERN_LOREBOOK_EXPORT_FORMAT),
  itemHandle: OpaqueHandle,
  entryCount: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  /**
   * The name the download carries. The Host names the file - as it does for the card export and
   * the backup - so one rule decides it rather than one per surface. The pattern is exactly what
   * no filesystem accepts: path separators, the Windows-reserved characters and control
   * characters.
   */
  fileName: Type.String({ minLength: 1, maxLength: 128, pattern: '^[^\\\\/:*?"<>|\\u0000-\\u001F]+$' }),
  document: Type.String({ minLength: 1 }),
});
