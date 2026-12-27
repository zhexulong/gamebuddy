import { type Static, type TSchema, Type } from "typebox";
import { TavernBrandIconVariantV1Schema } from "./brand-icon-variants.generated.js";

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const OpaqueHandle = Type.String({
  minLength: 22,
  maxLength: 128,
  pattern: "^[A-Za-z0-9_-]{22,128}$",
  format: "tavern-browser-canonical-base64url-v1",
});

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

const EmptyHeaders = strictObject({});
const CsrfHeaders = strictObject({ "x-csrf-token": OpaqueHandle });
const noQuery = strictObject({});
const noPath = strictObject({});
const BrowserSessionRouteFields = Object.freeze({
  auth: "browser_session" as const,
  origin: "same-origin" as const,
  csrf: "none" as const,
  idempotency: "none" as const,
  headers: EmptyHeaders,
  pathParams: noPath,
  query: noQuery,
});

export const BRAND_ICON_ROUTE_DESCRIPTORS = Object.freeze([
  Object.freeze({
    routeId: "settings.brand-icon.read" as const,
    method: "GET" as const,
    path: "/api/tavern/v1/settings/brand-icon" as const,
    operationId: "settings.brand-icon.read" as const,
    ...BrowserSessionRouteFields,
    success: { status: 200, contentType: "application/json", schema: TavernBrandIconPreferenceV1Schema },
  }),
  Object.freeze({
    routeId: "settings.brand-icon.update" as const,
    method: "PUT" as const,
    path: "/api/tavern/v1/settings/brand-icon" as const,
    operationId: "settings.brand-icon.update" as const,
    auth: "browser_session" as const,
    origin: "same-origin" as const,
    csrf: "required" as const,
    idempotency: "none" as const,
    headers: CsrfHeaders,
    pathParams: noPath,
    query: noQuery,
    request: TavernBrandIconPreferenceCommandV1Schema,
    success: { status: 200, contentType: "application/json", schema: TavernBrandIconPreferenceV1Schema },
  }),
]);

export const BRAND_ICON_OPERATION_ID_LITERALS = Object.freeze([
  Type.Literal("settings.brand-icon.read"),
  Type.Literal("settings.brand-icon.update"),
] as const);

export const BRAND_ICON_LABEL_KEY_LITERALS = Object.freeze([
  Type.Literal("tavern.operation.settings.brand-icon.read"),
  Type.Literal("tavern.operation.settings.brand-icon.update"),
] as const);

export const BRAND_ICON_SCHEMAS = Object.freeze({
  TavernBrandIconPreferenceV1Schema,
  TavernBrandIconPreferenceCommandV1Schema,
});
