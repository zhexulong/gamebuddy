import { Type } from "typebox";
import { ST_CARD_DECODER_LIMITS_V1 } from "../compatibility-manifest.v1.js";
import {
  ApiVersion,
  IDENTITY_PROFILE_TEXT_MAX_LENGTH,
  MAX_BEHAVIOUR_HOOKS,
  OpaqueHandle,
  Revision,
  strictObject,
} from "./schema-primitives.js";

/** The PNG card ceiling, base64-inflated - the decoder's own PNG input bound. */
const CARD_FILE_BASE64_MAX_CHARS = Math.ceil(ST_CARD_DECODER_LIMITS_V1.inputBytesPng / 3) * 4;
/**
 * One companion's own records exported as a standard Tavern V3 character card,
 * in the form the caller asked for.
 *
 * The JSON arm carries `card`, the card's own JSON TEXT - exactly the bytes the
 * browser saves - bounded by the decoder's own JSON input ceiling. The PNG arm
 * carries `cardFileBase64`, the WHOLE card file (her picture with the card inside
 * it) base64-encoded, bounded by the decoder's PNG input ceiling. Either way the
 * Host stays the one authority on how a card is built and the browser saves what
 * it was handed rather than re-serializing it. `fileName` is what the save dialog
 * offers, and `spec` is the card format's own declared version.
 *
 * `format` names which arm this is, so the browser never infers the file's kind
 * from anything as weak as an extension.
 */
export const CompanionCardExportV1Schema = Type.Union([
  strictObject({
    apiVersion: ApiVersion,
    format: Type.Literal("json"),
    spec: Type.Literal("chara_card_v3"),
    fileName: Type.String({ minLength: 1, maxLength: 200 }),
    card: Type.String({ minLength: 2, maxLength: ST_CARD_DECODER_LIMITS_V1.inputBytesJson }),
  }),
  // The PNG form: her picture with the card inside it, as the WHOLE card file,
  // base64. `cardFileBase64` is the same spelling `character.import.stage` uses
  // for a PNG card on the way in, so one format has one name in both directions.
  strictObject({
    apiVersion: ApiVersion,
    format: Type.Literal("png"),
    spec: Type.Literal("chara_card_v3"),
    fileName: Type.String({ minLength: 1, maxLength: 200 }),
    cardFileBase64: Type.String({ minLength: 2, maxLength: CARD_FILE_BASE64_MAX_CHARS }),
  }),
]);
/**
 * `companion.avatar.update`: the player's own picture for one roster companion.
 *
 * The payload is the WHOLE picture, base64 - the same spelling `character.import.stage`
 * uses for a PNG card, because it is the same thing arriving the same way: bytes the
 * browser read from the player's own disk. `avatarBase64` is bounded by the avatar
 * module's own ceiling, base64-inflated (`ceil(N/3)*4`), and that ceiling is the card
 * decoder's own `inputBytesPng` - the avatar IS the card's picture, so the number that
 * bounds an importable card is the number that bounds its picture. This module cannot
 * import that one (`host/src/tavern/companion-avatar/index.ts` reaches `node:fs`), so
 * `browser-contract/index.private.test.ts` holds `MAX_COMPANION_AVATAR_BYTES` and this bound to
 * the same number.
 *
 * The bound is enforced twice before any picture is written: the transport reads at most
 * `MAX_COMPANION_AVATAR_UPLOAD_BODY_BYTES`, and this schema refuses an encoded string
 * longer than a whole-ceiling picture encodes to. Neither is a check on a body that was
 * already buffered without a limit.
 */
export const MAX_COMPANION_AVATAR_BASE64_CHARS = Math.ceil(ST_CARD_DECODER_LIMITS_V1.inputBytesPng / 3) * 4;
/** The avatar upload's whole request ceiling: an at-ceiling base64 picture plus its JSON envelope. */
export const MAX_COMPANION_AVATAR_UPLOAD_BODY_BYTES = MAX_COMPANION_AVATAR_BASE64_CHARS + 8_192;
export const CompanionAvatarUploadCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  avatarBase64: Type.String({ minLength: 1, maxLength: MAX_COMPANION_AVATAR_BASE64_CHARS }),
});
/**
 * The read-back of one stored picture: which companion it belongs to, and the digest of
 * the bytes now on disk.
 *
 * The digest is the fact both directions share: it is the `ETag` the runtime asset face
 * publishes for `/assets/companions/<handle>/avatar.png`, so a browser holding the
 * previous picture revalidates against the same value an upload answered with, and "she
 * has a new picture" is never something the client has to guess. There is deliberately
 * no `expectedRevision`: a picture is not a conflict-prone document, so a replacement is
 * unconditional and this digest is the honest record of what replaced what.
 */
export const CompanionAvatarV1Schema = strictObject({
  apiVersion: ApiVersion,
  handle: OpaqueHandle,
  digest: Type.String({ minLength: 64, maxLength: 64, pattern: "^[0-9a-f]{64}$" }),
});
/**
 * `companion.delete`: remove one roster companion for good.
 *
 * Two things are named and nothing else: the opaque handle the roster projected
 * (`companion.list`), and the revision of her own `companion.json` record that the
 * roster read carried. The revision is a compare-and-set, not a version to bump: a
 * delete armed against a record that has moved on is refused, so the player never
 * destroys a companion from a screen that was showing a stale copy of her.
 *
 * The handle is the ONLY companion identity the request can name - a `companionId`, a
 * continuity, a path or a title is not expressible, exactly like the inspector, the card
 * export and the avatar upload.
 */
export const DeleteCompanionCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: Revision,
});
/**
 * What a completed `companion.delete` answers: the handle that no longer resolves, so the
 * surface can say which row went and drop exactly it.
 *
 * There is no revision to answer with and none to keep: the record is gone, and a
 * tombstone would be a second authority claiming she existed.
 */
export const CompanionDeletionV1Schema = strictObject({
  apiVersion: ApiVersion,
  handle: OpaqueHandle,
});
/**
 * Choosing which companion this installation plays.
 *
 * The body carries no identity beyond the opaque handle: a `companionId`, a continuity, a
 * path or a title is not expressible, exactly like the deletion, the inspector and the
 * avatar upload. Whatever the request has to record durably is derived by the Host from the
 * roster entry that handle already names.
 *
 * There is deliberately no revision here. Deleting and editing CAS on the record's revision
 * because they name a record; activating names the INSTALLATION's choice, whose compare-and-
 * set is the companion the surface read as in play - a fact the Host already holds and the
 * launcher re-checks, not something the browser could assert.
 */
export const ActivateCompanionCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
});
/**
 * What a completed `companion.activate` answers: the handle whose choice was recorded.
 *
 * `status` is `recorded` and there is no other value, because the Host only RECORDS the
 * choice. The switch itself belongs to the launcher: the companion in play is the deployment
 * identity's `companionId`, the semantic authority's database is bound to that one principal,
 * and `desktop/GameBuddy.Desktop/DeploymentIdentity.cs` is that identity's one authority. A
 * boolean `switched` here would claim an operation this Host cannot perform.
 */
export const CompanionActivationV1Schema = strictObject({
  apiVersion: ApiVersion,
  handle: OpaqueHandle,
  status: Type.Literal("recorded"),
});
/**
 * The mounted companion's own performance directive, as the durable identity
 * profile holds it (the imported card's `system_prompt`).
 *
 * `source` is provenance for the review surface: `card` while the text is
 * exactly what the imported card supplied, `player` once the player has edited
 * it. The member is absent (projected as null) when the card wrote none or the
 * player cleared it, so a cleared field reads as absent rather than as empty
 * text - the same shape the prompt renders.
 */
export const CompanionCharacterVoiceV1Schema = strictObject({
  text: Type.String({
    minLength: 1,
    maxLength: IDENTITY_PROFILE_TEXT_MAX_LENGTH,
    format: "tavern-browser-identity-profile-text-v1",
  }),
  source: Type.Union([Type.Literal("card"), Type.Literal("player")]),
});
/**
 * The companion voice read-back: the durable profile revision the browser must
 * CAS against plus the effective directive (null when absent).
 */
export const CompanionVoiceV1Schema = strictObject({
  apiVersion: ApiVersion,
  profileRevision: Revision,
  characterVoice: Type.Union([CompanionCharacterVoiceV1Schema, Type.Null()]),
});
/**
 * One edit or one clear of the mounted companion's performance directive. An
 * edit always re-authors the text as the player's (`source: "player"`); a clear
 * removes the field entirely rather than storing empty text.
 */
export const UpdateCompanionVoiceCommandV1Schema = Type.Union([
  strictObject({
    apiVersion: ApiVersion,
    expectedProfileRevision: Revision,
    text: Type.String({
      minLength: 1,
      maxLength: IDENTITY_PROFILE_TEXT_MAX_LENGTH,
      format: "tavern-browser-identity-profile-text-v1",
    }),
  }),
  strictObject({
    apiVersion: ApiVersion,
    expectedProfileRevision: Revision,
    clear: Type.Literal(true),
  }),
]);
/**
 * The most example dialogues the browser may send or receive: the identity profile's own
 * few-shot ceiling (`MAX_EXAMPLES`), so a set this surface accepted is a set the durable
 * validator accepts.
 */
export const MAX_COMPANION_EXAMPLES = 64;
/**
 * One few-shot example: a player turn and her reply, as the durable profile holds them.
 *
 * The pair is two fields and not one block of text: the prompt renders each half on its own
 * line (`renderIdentityProfile`), and a single field would make the browser parse two
 * speakers back out of prose the player typed.
 */
export const CompanionExamplePairV1Schema = strictObject({
  user: Type.String({
    minLength: 1,
    maxLength: IDENTITY_PROFILE_TEXT_MAX_LENGTH,
    format: "tavern-browser-identity-profile-text-v1",
  }),
  companion: Type.String({
    minLength: 1,
    maxLength: IDENTITY_PROFILE_TEXT_MAX_LENGTH,
    format: "tavern-browser-identity-profile-text-v1",
  }),
});
/**
 * Her example dialogues as the durable identity profile holds them (the reviewed card's
 * `mes_example`), plus the profile revision the browser CASes against.
 *
 * An empty list is an empty list: the profile does not carry the member at all, which is the
 * state the card export writes no `mes_example` for and the state the prompt renders nothing
 * for. The read is not the place to tell those apart - there is nothing to show either way.
 */
/** The most rules a card may carry, mirrored from `BEHAVIOUR_HOOK_LIMITS.maxHooks`. */
export const CompanionExamplesV1Schema = strictObject({
  apiVersion: ApiVersion,
  profileRevision: Revision,
  examples: Type.Array(CompanionExamplePairV1Schema, { maxItems: MAX_COMPANION_EXAMPLES }),
});
/**
 * One save of her example dialogues: the whole set, CASed on the profile revision the browser
 * read. An empty array clears them, which removes the profile member rather than storing an
 * empty list - the shape the prompt and the card export both read as "she has none".
 */
export const UpdateCompanionExamplesCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedProfileRevision: Revision,
  examples: Type.Array(CompanionExamplePairV1Schema, { maxItems: MAX_COMPANION_EXAMPLES }),
});
/**
 * The habit list as the panel reads it: one readable line per rule, the player's switches marked, and the ids that no
 * longer name a rule (what a re-imported card leaves behind).
 */
/**
 * One save of her switches: the whole disabled set, CASed on the profile revision the browser read. An empty array
 * restores the card's own set, which removes the profile member rather than storing an empty list - the shape every
 * reader treats as "the card decides".
 */
export const UpdateCompanionHabitsCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedProfileRevision: Revision,
  disabledHookIds: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: MAX_BEHAVIOUR_HOOKS }),
});
/** Create companion from a player-supplied display name; Host mints all IDs. */
export const CreateCompanionCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  name: Type.String({ minLength: 1, maxLength: 128 }),
});
/** Player persona projection: revision and safe display fields only. */
export const PersonaV1Schema = strictObject({
  apiVersion: ApiVersion,
  present: Type.Boolean(),
  revision: Type.Union([Revision, Type.Null()]),
  name: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  description: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
});
export const PersonaUpdateCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: Type.Union([Revision, Type.Literal(0)]),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  description: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
});
/** Player scenario projection: safe display fields plus a bounded preview. */
export const ScenarioV1Schema = strictObject({
  apiVersion: ApiVersion,
  present: Type.Boolean(),
  revision: Type.Union([Revision, Type.Null()]),
  name: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  description: Type.Union([Type.String({ minLength: 1, maxLength: 8192 }), Type.Null()]),
  preview: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
});
export const ScenarioUpdateCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: Type.Union([Revision, Type.Literal(0)]),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  description: Type.String({ minLength: 1, maxLength: 8192 }),
});
/** Player greeting set projection: variants with bounded label + verbatim text. */
export const GreetingV1Schema = strictObject({
  apiVersion: ApiVersion,
  present: Type.Boolean(),
  revision: Type.Union([Revision, Type.Null()]),
  label: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  variants: Type.Array(
    strictObject({
      label: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
      text: Type.String({ minLength: 1, maxLength: 8192 }),
    }),
    { maxItems: 16 },
  ),
});
export const GreetingUpdateCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  expectedRevision: Type.Union([Revision, Type.Literal(0)]),
  label: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  variants: Type.Array(
    strictObject({
      label: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
      text: Type.String({ minLength: 1, maxLength: 8192 }),
    }),
    { minItems: 1, maxItems: 16 },
  ),
});
