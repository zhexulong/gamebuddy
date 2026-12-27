import { Type } from "typebox";
import { ST_CARD_DECODER_LIMITS_V1 } from "../compatibility-manifest.v1.js";
import { ApiVersion, OpaqueHandle, Revision, strictObject } from "./schema-primitives.js";

/**
 * Reviewed ST-card import pipeline (design/28 Import/export row).
 *
 * One Host-minted opaque importId per card submission; four operations:
 *   stage   POST /imports                — submit a character card JSON (bounded)
 *   read    GET  /imports/:importId      — safe review data (fields + dispositions)
 *   review  POST /imports/:importId/review  — record explicit eligible-field review
 *   confirm POST /imports/:importId/confirm— provision the reviewed companion
 *
 * The card body is the ONLY input the player submits. Everything read back is a
 * derived, player-readable projection: candidate field summaries (field,
 * eligibility, char count — never body text), inert disposition rows, and the
 * confirmed companion name. Unsupported card content is shown as not included
 * and never executed.
 */
export const StCardImportFieldSummaryV1Schema = strictObject({
  field: Type.String({ minLength: 1, maxLength: 64 }),
  eligibility: Type.Union([
    Type.Literal("candidate_only"),
    Type.Literal("profile_eligible_after_explicit_review"),
    Type.Literal("never_runtime"),
  ]),
  chars: Revision,
});
export const StCardImportDispositionV1Schema = strictObject({
  field: Type.String({ minLength: 1, maxLength: 128 }),
  classification: Type.Union([
    Type.Literal("accepted_typed"),
    Type.Literal("preserved_opaque"),
    Type.Literal("dropped_unsupported"),
    Type.Literal("rejected_invalid"),
  ]),
  reason: Type.String({ minLength: 1, maxLength: 128 }),
});
/**
 * One macro that kept authored material out of the imported companion: a field-level loss such as a closing direction
 * the catalog will omit whole.
 *
 * `standard` is whether SillyTavern itself defines the macro - rendered by the reader, or deliberately left literal. It
 * is only ever a statement about the macros this importer knows, which is why `false` reads as "unrecognised" rather
 * than as "not a SillyTavern macro".
 */
export const StCardImportOmittedMacroV1Schema = strictObject({
  token: Type.String({ minLength: 1, maxLength: 64 }),
  standard: Type.Boolean(),
});
/**
 * One world-book entry an OLDER build dropped, named the way the card named it.
 *
 * Declared because the member is accepted on read: an import record written by that build still carries one, and a
 * reader with an exact key set must keep reading it. This build produces none - a world-book entry is carried whatever
 * macros it holds (`st-card-import.ts`).
 */
export const StCardImportOmittedEntryV1Schema = strictObject({
  title: Type.String({ minLength: 1, maxLength: 256 }),
  macros: Type.Array(StCardImportOmittedMacroV1Schema, { maxItems: 8 }),
});
/**
 * One counted loss inside an accepted field (a card's own directive beyond the
 * voice bound is `system_prompt` / `character_voice_too_long`). It is the
 * decoder's own loss ledger, surfaced so a review never has to infer a loss.
 *
 * `omitted` names the lost items where the player can act on them. It is capped, so it can be shorter than `count` - the
 * count is the truth and the list is the sample the player is shown. Older records only (see
 * `StCardImportOmittedEntryV1Schema`); this build never sends it.
 */
export const StCardImportLossV1Schema = strictObject({
  field: Type.String({ minLength: 1, maxLength: 128 }),
  reason: Type.String({ minLength: 1, maxLength: 128 }),
  count: Revision,
  omitted: Type.Optional(Type.Array(StCardImportOmittedEntryV1Schema, { maxItems: 32 })),
  /**
   * The macros behind a field-level loss. Declared-optional and additive, and a DIFFERENT member from
   * `omitted` on purpose: that one names a dropped world-book entry (with its own `title`), while a field
   * has no title of its own - `field` already names it.
   */
  macros: Type.Optional(Type.Array(StCardImportOmittedMacroV1Schema, { maxItems: 8 })),
});
/**
 * The card-file ceiling, base64-inflated: `ST_CARD_DECODER_LIMITS_V1.inputBytesPng`
 * is the decoder's own limit on a PNG card's bytes, and base64 costs 4 characters
 * per 3 bytes. Computed from that one number rather than spelled again, so the
 * wire and the decoder can never disagree about what a card file may be.
 */
const MAX_PNG_CARD_BASE64_CHARS = Math.ceil(ST_CARD_DECODER_LIMITS_V1.inputBytesPng / 3) * 4;
/**
 * The stage route's request-body ceiling: the union's larger arm plus a small
 * JSON envelope. Base64 uses no character JSON escapes, so the margin only has
 * to cover the field names - unlike a decoded-text limit, which a `\uXXXX`
 * escape can inflate sixfold (`MAX_TEXT_UTF8_BYTES`).
 */
export const MAX_ST_CARD_IMPORT_BODY_BYTES = MAX_PNG_CARD_BASE64_CHARS + 8_192;
/**
 * `character.import.stage`'s body: a bounded tagged union, because a card on
 * disk is one of exactly two things and the Host must know which without
 * guessing.
 *
 *  - `json`: the card's own text - a `.json` file, or text the player pasted.
 *  - `png`: the WHOLE picked file, base64. A PNG card's picture and the `tEXt`
 *    chunk carrying its card are the same object, so a browser that sent the
 *    card's fields and its picture as two fields would be asserting a pairing no
 *    Host could check. Sending the file makes the pairing structural: the Host's
 *    own decoder reads the card's fields and its picture out of the one byte
 *    string the Host itself read.
 */
export const StageStCardImportCommandV1Schema = Type.Union([
  strictObject({
    apiVersion: ApiVersion,
    cardSource: Type.Literal("json"),
    card: Type.String({ minLength: 1, maxLength: ST_CARD_DECODER_LIMITS_V1.inputBytesJson }),
  }),
  strictObject({
    apiVersion: ApiVersion,
    cardSource: Type.Literal("png"),
    cardFileBase64: Type.String({ minLength: 1, maxLength: MAX_PNG_CARD_BASE64_CHARS }),
  }),
]);
/**
 * The reviewed import's own report of what it read and what it will keep.
 *
 * None of these arrays carries a `maxItems`, and that is deliberate: every one of them is DERIVED
 * from the card (`st-card-import-service.ts:candidateFromReport`), whose size the stage route has
 * already bounded (`MAX_ST_CARD_IMPORT_BODY_BYTES`). A fixed row cap therefore cannot bound the
 * Host's work - it can only refuse a projection the Host itself just built. One did: `32` was
 * smaller than the rows the product's own shipped companion produces (her 17 examples and 12
 * world-book entries are 39 rows), so exporting her card and importing it back answered
 * `503 runtime_unavailable` and the player was told "无法导入该角色卡。" for a card this Host wrote.
 */
export const StCardImportStageResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  importId: OpaqueHandle,
  name: Type.String({ minLength: 1, maxLength: 128 }),
  candidateRevision: Revision,
  fields: Type.Array(StCardImportFieldSummaryV1Schema),
  dispositions: Type.Array(StCardImportDispositionV1Schema),
  losses: Type.Optional(Type.Array(StCardImportLossV1Schema)),
});
export const StCardImportReadResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  importId: OpaqueHandle,
  name: Type.String({ minLength: 1, maxLength: 128 }),
  candidateRevision: Revision,
  reviewed: Type.Boolean(),
  reviewedFields: Type.Array(Type.String({ minLength: 1, maxLength: 64 })),
  fields: Type.Array(StCardImportFieldSummaryV1Schema),
  dispositions: Type.Array(StCardImportDispositionV1Schema),
  losses: Type.Optional(Type.Array(StCardImportLossV1Schema)),
});
export const ReviewStCardImportCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  reviewedFields: Type.Array(Type.String({ minLength: 1, maxLength: 64 })),
  approvedAtMs: Revision,
});
export const StCardImportReviewResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  importId: OpaqueHandle,
  reviewedFields: Type.Array(Type.String({ minLength: 1, maxLength: 64 })),
  approvedAtMs: Revision,
});
export const ConfirmStCardImportCommandV1Schema = strictObject({ apiVersion: ApiVersion });
/** The confirmed result is the same safe companion name projection as create. */
export const StCardImportConfirmResultV1Schema = strictObject({
  apiVersion: ApiVersion,
  name: Type.String({ minLength: 1, maxLength: 128 }),
});
/**
 * Player-readable loss report per disposition class (design/28 Import/export
 * row): how many raw card fields the decoder kept or dropped, by class.
 */
export const StCardImportDispositionCountsV1Schema = strictObject({
  accepted_typed: Revision,
  preserved_opaque: Revision,
  dropped_unsupported: Revision,
  rejected_invalid: Revision,
});
/**
 * One durable evidence row for a confirmed import: when, which card it came
 * from, and what it kept or dropped by class. It carries no card body text and
 * grants no capability — it can never change what an import did.
 */
export const StCardImportHistoryEntryV1Schema = strictObject({
  importId: OpaqueHandle,
  occurredAtMs: Revision,
  cardName: Type.String({ minLength: 1, maxLength: 128 }),
  counts: StCardImportDispositionCountsV1Schema,
});
export const StCardImportHistoryV1Schema = strictObject({
  apiVersion: ApiVersion,
  entries: Type.Array(StCardImportHistoryEntryV1Schema, {}),
});
