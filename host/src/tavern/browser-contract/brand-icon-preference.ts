import { type Static, type TSchema, Type } from "typebox";
import { TavernBrandIconVariantV1Schema } from "./brand-icon-variants.generated.js";

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const TavernBrandIconPreferenceV1Schema = strictObject({
  revision: Revision,
  brandIconVariant: TavernBrandIconVariantV1Schema,
});
export const TavernBrandIconPreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  brandIconVariant: TavernBrandIconVariantV1Schema,
});
export type TavernBrandIconPreferenceV1 = Static<typeof TavernBrandIconPreferenceV1Schema>;
export type TavernBrandIconPreferenceCommandV1 = Static<typeof TavernBrandIconPreferenceCommandV1Schema>;

export const BRAND_ICON_SCHEMAS = Object.freeze({
  TavernBrandIconPreferenceV1Schema,
  TavernBrandIconPreferenceCommandV1Schema,
});
