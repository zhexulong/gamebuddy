import { BRAND_ICON_VARIANTS, type BrandIconVariant } from "./brand-icon-variants.generated";

export type TavernBrandIconPreferenceV1 = Readonly<{
  revision: number;
  brandIconVariant: BrandIconVariant;
}>;

export type TavernBrandIconPreferenceCommandV1 = Readonly<{
  expectedRevision: number;
  brandIconVariant: BrandIconVariant;
}>;

const BRAND_ICON_SETTINGS_PATH = "/api/tavern/v1/settings/brand-icon";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBrandIconVariant(value: unknown): value is BrandIconVariant {
  return typeof value === "string" && (BRAND_ICON_VARIANTS as readonly string[]).includes(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function validateBrandIconPreference(value: unknown): TavernBrandIconPreferenceV1 {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    !isNonNegativeSafeInteger(value.revision) ||
    !isBrandIconVariant(value.brandIconVariant)
  ) {
    throw new Error("brand_icon_preference_protocol_error");
  }
  return { revision: value.revision, brandIconVariant: value.brandIconVariant };
}

export class BrandIconPreferenceApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(code ?? `brand_icon_preference_http_${String(status)}`);
    this.name = "BrandIconPreferenceApiError";
    this.status = status;
    this.code = code;
  }
}

async function parseErrorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as unknown;
    if (isRecord(body) && typeof body.code === "string") return body.code;
    if (isRecord(body) && isRecord(body.problem) && typeof body.problem.code === "string") return body.problem.code;
    return null;
  } catch {
    return null;
  }
}

export async function readBrandIconPreference(fetchLike: typeof fetch = fetch): Promise<TavernBrandIconPreferenceV1> {
  const response = await fetchLike(BRAND_ICON_SETTINGS_PATH, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new BrandIconPreferenceApiError(response.status, await parseErrorCode(response));
  return validateBrandIconPreference(await response.json());
}

export async function updateBrandIconPreference(
  command: TavernBrandIconPreferenceCommandV1,
  csrfToken: string,
  fetchLike: typeof fetch = fetch,
): Promise<TavernBrandIconPreferenceV1> {
  if (
    !isNonNegativeSafeInteger(command.expectedRevision) ||
    !isBrandIconVariant(command.brandIconVariant) ||
    csrfToken.length === 0
  ) {
    throw new Error("brand_icon_preference_command_invalid");
  }
  const response = await fetchLike(BRAND_ICON_SETTINGS_PATH, {
    method: "PUT",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "x-csrf-token": csrfToken,
    },
    body: JSON.stringify({
      expectedRevision: command.expectedRevision,
      brandIconVariant: command.brandIconVariant,
    }),
  });
  if (!response.ok) throw new BrandIconPreferenceApiError(response.status, await parseErrorCode(response));
  return validateBrandIconPreference(await response.json());
}
