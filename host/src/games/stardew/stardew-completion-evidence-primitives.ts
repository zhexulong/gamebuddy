export function integerEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export function finiteEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function isNoneOrOpaqueEvidenceValue(value: string | undefined): value is string {
  return value === "none" || hasOpaqueEvidenceValue(value);
}

export function signedIntegerEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^-?(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export function positiveIntegerEvidence(value: string | undefined): number | null {
  const number = integerEvidenceValue(value);
  return number !== null && number > 0 ? number : null;
}

export function hasBoundedNonemptyEvidenceValue(value: string | undefined): value is string {
  return hasOpaqueEvidenceValue(value);
}

export function isToolSelectionBeforeValue(value: string | undefined): value is string {
  return value === "none" || hasOpaqueEvidenceValue(value);
}

export function hasTileEvidenceValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const match = /^(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/.exec(value);
  return match !== null && Number(match[1]) <= 1000 && Number(match[2]) <= 1000;
}

export function hasFootprintEvidenceValue(value: string | undefined): boolean {
  return value !== undefined && /^(?:0|[1-9][0-9]*),(?:0|[1-9][0-9]*):[1-9][0-9]*x[1-9][0-9]*$/.test(value);
}

export function hasOpaqueEvidenceValue(value: string | undefined): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !["none", "null", "undefined", "true", "false", "nan", "infinity"].includes(value.toLowerCase())
  );
}

export function hasModalOwnerEvidenceValue(value: string | undefined): boolean {
  return value === "none" || (value !== undefined && /^execution:[A-Za-z0-9_-]{1,128}$/.test(value));
}

export function hasOpaqueIdEvidenceValue(value: string | undefined): value is string {
  return hasOpaqueEvidenceValue(value) && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
