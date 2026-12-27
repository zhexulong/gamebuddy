import { type TSchema, Type } from "typebox";
import { PRESET_NOT_APPLIED_CODES } from "../../tavern/preset-sampling.js";
import {
  MAX_PRESET_ENTRY_IDENTIFIER_LENGTH,
  PRESET_NAME_CHARS,
  PresetAssemblyBranchesV1Schema,
} from "./preset-branch-contract.js";

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const ApiVersion = Type.Literal(1);

/** Where an effective sampler value came from. `unset` means no layer sets it, so nothing is sent. */
export const PresetSamplingSourceV1Schema = Type.Union([
  Type.Literal("preset"),
  Type.Literal("player"),
  Type.Literal("model"),
  Type.Literal("thinking-level"),
  Type.Literal("unset"),
]);
/**
 * One sampler key's value in force and the layer that decided it (§5).
 *
 * `value` is null exactly when `source` is `unset`: JSON cannot carry `undefined`, and a row that
 * lost its value that way would be an omitted row - which a player reads as "there is no such
 * setting", the opposite of the fact.
 */
export const PresetSamplingRowV1Schema = strictObject({
  key: Type.String({ minLength: 1, maxLength: 64 }),
  value: Type.Union([Type.Number(), Type.Null()]),
  source: PresetSamplingSourceV1Schema,
});
/**
 * Why the sampler reading could not be taken.
 *
 * `no_composed_model` is the whole set today and it is a NAMED absence: the reading is taken
 * against the composed model the adapter will send, and no preset is bound to the runtime yet.
 * A closed union rather than a free string, so a reason the browser has no line for cannot be
 * published as prose.
 */
export const PresetSamplingUnavailableV1Schema = strictObject({
  unavailable: Type.Union([Type.Literal("no_composed_model")]),
});
/** One macro the preset spells that this product will not evaluate, with the entries that spell it. */
export const PresetAssemblyMacroV1Schema = strictObject({
  code: Type.String({ minLength: 1, maxLength: 192 }),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  entries: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1 }),
});
/**
 * One preset field this product recognises and does not send, by name and reason class.
 *
 * The code union is DERIVED from `preset-sampling.ts`'s `PRESET_NOT_APPLIED_CODES` rather than restated: the table
 * that decides which fields are reported is also the table that decides which reasons exist, and two spellings of
 * that set is how a wire grows a reason no producer emits. The prose sentence beside each code stays in the Host - a
 * reason the browser has no line for cannot be published as prose.
 */
export const PresetNotAppliedV1Schema = strictObject({
  field: Type.String({ minLength: 1, maxLength: 64 }),
  code: Type.Union(PRESET_NOT_APPLIED_CODES.map((code) => Type.Literal(code))),
});
/** One entry placed inside the transcript by `injection_depth`. */
export const PresetAssemblyDepthBlockV1Schema = strictObject({
  identifier: Type.String({ minLength: 1, maxLength: 128 }),
  depth: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
});
/**
 * One stored preset, assembled: the entry partition, the slots with no source, the macros this
 * product declines, the depth injection, and the sampler reading.
 *
 * `sampling` is one shape or the other, never both and never neither: rows say what will be sent,
 * `{ unavailable }` says the reading does not exist and why. A body carrying both would state two
 * things about one fact, and a body carrying neither leaves the player unable to tell "nothing is
 * sent" from "nobody looked".
 */
export const PresetAssemblySurfaceV1Schema = strictObject({
  presetId: Type.String({ minLength: 1, maxLength: 128 }),
  name: Type.Union([Type.String({ minLength: 1, maxLength: PRESET_NAME_CHARS }), Type.Null()]),
  revision: Revision,
  entries: strictObject({ total: Revision, enabled: Revision, disabled: Revision }),
  disabledEntries: Type.Array(Type.String({ minLength: 1, maxLength: 128 })),
  unfilledMarkers: Type.Array(Type.String({ minLength: 1, maxLength: 128 })),
  macros: Type.Array(PresetAssemblyMacroV1Schema),
  depth: strictObject({
    count: Revision,
    depths: Type.Array(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
    blocks: Type.Array(PresetAssemblyDepthBlockV1Schema),
  }),
  sampling: Type.Union([Type.Array(PresetSamplingRowV1Schema, { maxItems: 8 }), PresetSamplingUnavailableV1Schema]),
  notApplied: Type.Array(PresetNotAppliedV1Schema, { maxItems: 16 }),
  branches: Type.Optional(PresetAssemblyBranchesV1Schema),
});
/**
 * Which preset is IN FORCE for this installation: one fact, three named states.
 *
 * `none` is the ordinary state of a player who has bound nothing; `bound` names a preset the store
 * holds and will assemble this installation's requests; `missing` names a preset that was bound and
 * has since been deleted - kept rather than folded into `none`, because a binding that silently
 * becomes "nothing bound" makes a player's own choice invisible and unactionable.
 *
 * Optional on the read body because it is an addition to a shipped v1 read: the browser mirror's
 * strictness is then the CONTRACT's, and an older panel keeps reading the body it already knows.
 */
export const PresetActiveBindingV1Schema = Type.Union([
  strictObject({ state: Type.Literal("none") }),
  strictObject({ state: Type.Literal("bound"), presetId: Type.String({ minLength: 1, maxLength: 128 }) }),
  strictObject({ state: Type.Literal("missing"), presetId: Type.String({ minLength: 1, maxLength: 128 }) }),
]);
/**
 * `GET /api/tavern/v1/presets`: every preset the durable store holds, one assembly row each.
 *
 * The cap is the browser mirror's own (`MAX_PRESETS` in
 * `dialogue-web/src/preset-assembly-surface.ts`): a readout the surface refuses to draw is not a
 * readout, so the wire carries the same ceiling rather than a longer list the panel would reject.
 */
export const PresetIdSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[A-Za-z0-9._-]{1,128}$",
});

export const PresetAssemblyReadV1Schema = strictObject({
  apiVersion: ApiVersion,
  presets: Type.Array(PresetAssemblySurfaceV1Schema),
  activePreset: Type.Optional(PresetActiveBindingV1Schema),
});

export const PresetImportCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  presetId: PresetIdSchema,
  document: Type.Object({}, { additionalProperties: true }),
});

export const PresetDeleteCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  presetId: PresetIdSchema,
});

export const PresetBindCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  presetId: Type.Union([PresetIdSchema, Type.Null()]),
});

export const PresetEntrySetEnabledCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  presetId: PresetIdSchema,
  identifier: Type.String({ minLength: 1, maxLength: MAX_PRESET_ENTRY_IDENTIFIER_LENGTH }),
  enabled: Type.Boolean(),
});

export const PresetExportQueryV1Schema = strictObject({
  presetId: PresetIdSchema,
});

export const PresetExportV1Schema = strictObject({
  apiVersion: ApiVersion,
  presetId: PresetIdSchema,
  document: Type.Object({}, { additionalProperties: true }),
});
