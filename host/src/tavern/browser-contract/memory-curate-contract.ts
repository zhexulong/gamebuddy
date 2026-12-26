import { type Static, type TSchema, Type } from "typebox";

const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });

export const TavernMemoryCollectionConsentV1Schema = Type.Union([Type.Literal("accepted"), Type.Literal("revoked")]);
export const TavernMemoryCollectionPreferenceV1Schema = strictObject({
  revision: Revision,
  consent: TavernMemoryCollectionConsentV1Schema,
  decidedAtMs: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
});
export const TavernMemoryCollectionPreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  consent: TavernMemoryCollectionConsentV1Schema,
});

export type TavernMemoryCollectionConsentV1 = Static<typeof TavernMemoryCollectionConsentV1Schema>;
export type TavernMemoryCollectionPreferenceV1 = Static<typeof TavernMemoryCollectionPreferenceV1Schema>;
export type TavernMemoryCollectionPreferenceCommandV1 = Static<typeof TavernMemoryCollectionPreferenceCommandV1Schema>;

export const TavernMemoryCuratePreferenceV1Schema = strictObject({
  revision: Revision,
  autoEnabled: Type.Boolean(),
});
export const TavernMemoryCuratePreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  autoEnabled: Type.Boolean(),
});
export const TavernMemoryCurateStatusV1Schema = Type.Union([
  Type.Literal("completed"),
  Type.Literal("not_applicable"),
  Type.Literal("busy"),
  Type.Literal("unavailable"),
  Type.Literal("failed"),
]);
export const TavernMemoryCurateCommandV1Schema = strictObject({});
export const TavernMemoryCurateResultV1Schema = strictObject({
  status: TavernMemoryCurateStatusV1Schema,
  merged: Type.Integer({ minimum: 0 }),
  deleted: Type.Integer({ minimum: 0 }),
  archived: Type.Integer({ minimum: 0 }),
  detail: Type.Union([Type.String({ maxLength: 240 }), Type.Null()]),
});

export type TavernMemoryCuratePreferenceV1 = Static<typeof TavernMemoryCuratePreferenceV1Schema>;
export type TavernMemoryCuratePreferenceCommandV1 = Static<typeof TavernMemoryCuratePreferenceCommandV1Schema>;
export type TavernMemoryCurateStatusV1 = Static<typeof TavernMemoryCurateStatusV1Schema>;
export type TavernMemoryCurateResultV1 = Static<typeof TavernMemoryCurateResultV1Schema>;

export function buildMemoryMutationCommandSchema<TApi extends TSchema, THandle extends TSchema, TText extends TSchema>(
  apiVersion: TApi,
  opaqueHandle: THandle,
  memoryText: TText,
) {
  const saveId = Type.String({ minLength: 1, maxLength: 256 });
  const base = { apiVersion, expectedProjectionRevision: opaqueHandle };
  return Type.Union([
    strictObject({ ...base, operation: Type.Literal("create"), content: memoryText }),
    strictObject({ ...base, operation: Type.Literal("update"), handle: opaqueHandle, content: memoryText }),
    strictObject({ ...base, operation: Type.Literal("archive"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("restore"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("delete"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("update_chapter"), handle: opaqueHandle, content: memoryText }),
    strictObject({ ...base, operation: Type.Literal("delete_chapter"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("shared_premises_edit"), saveId, content: memoryText }),
    strictObject({ ...base, operation: Type.Literal("shared_premises_pause"), saveId, paused: Type.Boolean() }),
    strictObject({ ...base, operation: Type.Literal("shared_premises_lock"), saveId, locked: Type.Boolean() }),
    strictObject({ ...base, operation: Type.Literal("pin"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("unpin"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("dismiss_note"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("lock_note"), handle: opaqueHandle }),
    strictObject({ ...base, operation: Type.Literal("unlock_note"), handle: opaqueHandle }),
  ]);
}
