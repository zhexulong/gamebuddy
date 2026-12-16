import type { ActionRegistrationDescriptor } from "./protocol.js";
import { MAX_ARGUMENT_DESCRIPTION_LENGTH } from "../../../bridge-protocol/frame.js";
import { hasExactKeysOrOptional, hasOnlyKeys, isRecord } from "./protocol-target-facts.js";

export const KNOWN_ACTION_DESCRIPTOR_KEYS = [
  "arguments",
  "argumentSchema",
  "outputFacts",
  "resourceTemplate",
  "effect",
  "evidenceSchema",
  "nativeBinding",
  "canonicalCodec",
  "watchdogMs",
  "approach",
  "postcondition",
  "targetFamily",
  "synthetic",
  "sceneTarget",
  "effects",
  "label",
  "targetKinds",
  "clears",
] as const;

const DESCRIPTOR_ARG_KEYS = [
  "name",
  "type",
  "enum",
  "boundedEnumValues",
  "description",
  "resolvedAtExecution",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
] as const;

function isDeclaredArgumentRange(argument: Readonly<Record<string, unknown>>): boolean {
  for (const key of ["minimum", "maximum", "minLength", "maxLength"])
    if (key in argument && argument[key] !== undefined && !Number.isSafeInteger(argument[key])) return false;
  return true;
}

function isStringArrayWithin(value: unknown, maxLength: number): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 128 &&
    value.every((item) => typeof item === "string" && item.length > 0 && item.length <= maxLength)
  );
}

function isValidDescriptorArgument(arg: unknown): boolean {
  if (!(isRecord(arg) && hasOnlyKeys(arg, DESCRIPTOR_ARG_KEYS))) return false;
  if (typeof arg.name !== "string" || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(arg.name)) return false;
  if (typeof arg.type !== "string" || arg.type.length === 0 || arg.type.length > 64) return false;
  if (!isDeclaredArgumentRange(arg)) return false;
  if (
    arg.description !== undefined &&
    (typeof arg.description !== "string" ||
      arg.description.length === 0 ||
      arg.description.length > MAX_ARGUMENT_DESCRIPTION_LENGTH)
  )
    return false;
  if (arg.enum !== undefined && !isStringArrayWithin(arg.enum, 64)) return false;
  if (arg.resolvedAtExecution !== undefined && arg.resolvedAtExecution !== true) return false;
  if (arg.boundedEnumValues !== undefined && !isStringArrayWithin(arg.boundedEnumValues, 64)) return false;
  return true;
}

function isValidDescriptorArguments(value: Readonly<Record<string, unknown>>): boolean {
  if (value.arguments !== undefined) {
    if (!Array.isArray(value.arguments) || value.arguments.length > 32) return false;
    if (!value.arguments.every(isValidDescriptorArgument)) return false;
  }
  if (value.argumentSchema !== undefined) {
    if (!isRecord(value.argumentSchema)) return false;
    for (const [key, prop] of Object.entries(value.argumentSchema)) {
      if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(key)) return false;
      if (!isRecord(prop) || typeof prop.type !== "string" || !isDeclaredArgumentRange(prop)) return false;
      if (prop.resolvedAtExecution !== undefined && prop.resolvedAtExecution !== true) return false;
      if (prop.enum !== undefined && !isStringArrayWithin(prop.enum, 64)) return false;
    }
  }
  return true;
}

function isValidResourceTemplate(template: unknown): boolean {
  if (typeof template === "string") return template.length <= 128;
  if (!(isRecord(template) && Array.isArray(template.claims))) return false;
  return template.claims.every((c) => isRecord(c) && typeof c.key === "string" && typeof c.value === "string");
}

function isValidBoundedString(value: unknown, maxLength = 128): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function isValidDescriptorApproach(approach: unknown): boolean {
  if (!(isRecord(approach) && hasExactKeysOrOptional(approach, ["relation"], ["withinTiles"]))) return false;
  if (!isValidBoundedString(approach.relation, 64)) return false;
  return (
    !("withinTiles" in approach) || (Number.isSafeInteger(approach.withinTiles) && (approach.withinTiles as number) > 0)
  );
}

function isValidDescriptorSceneTarget(scene: unknown): boolean {
  if (!(isRecord(scene) && hasOnlyKeys(scene, ["type", "version", "required", "requiredProperties"]))) return false;
  if (!(isValidBoundedString(scene.type, 128) && Number.isSafeInteger(scene.version)) || (scene.version as number) < 0)
    return false;
  if (typeof scene.required !== "boolean" || !Array.isArray(scene.requiredProperties)) return false;
  return scene.requiredProperties.every((name) => isValidBoundedString(name, 64));
}

function isValidDescriptorSceneAndPresentation(value: Readonly<Record<string, unknown>>): boolean {
  if (value.approach !== undefined && !isValidDescriptorApproach(value.approach)) return false;
  if (
    value.targetFamily !== undefined &&
    !(isValidBoundedString(value.targetFamily, 64) && /^[a-z][a-zA-Z0-9]{0,63}$/.test(value.targetFamily as string))
  )
    return false;
  if (value.label !== undefined || value.targetKinds !== undefined) {
    if (!isValidBoundedString(value.label, 128) || (value.label as string).trim().length === 0) return false;
    if (!Array.isArray(value.targetKinds) || value.targetKinds.length === 0 || value.targetKinds.length > 8)
      return false;
    if (!value.targetKinds.every((kind) => typeof kind === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(kind)))
      return false;
  }
  return value.sceneTarget === undefined || isValidDescriptorSceneTarget(value.sceneTarget);
}

export function isValidActionDescriptor(value: unknown): value is ActionRegistrationDescriptor {
  if (!(isRecord(value) && hasOnlyKeys(value, KNOWN_ACTION_DESCRIPTOR_KEYS))) return false;
  if (!isValidDescriptorArguments(value)) return false;
  if (
    value.outputFacts !== undefined &&
    !(isRecord(value.outputFacts) && Object.values(value.outputFacts).every((v) => typeof v === "string"))
  )
    return false;
  if (value.resourceTemplate !== undefined && !isValidResourceTemplate(value.resourceTemplate)) return false;
  if (value.effect !== undefined && value.effect !== "read" && value.effect !== "write") return false;
  if (value.evidenceSchema !== undefined && typeof value.evidenceSchema !== "string" && !isRecord(value.evidenceSchema))
    return false;
  if (value.nativeBinding !== undefined && !isValidBoundedString(value.nativeBinding)) return false;
  if (value.canonicalCodec !== undefined && !isValidBoundedString(value.canonicalCodec)) return false;
  if (
    value.postcondition !== undefined &&
    !isValidBoundedString(value.postcondition) &&
    !(isRecord(value.postcondition) && isValidBoundedString(value.postcondition.name))
  )
    return false;
  if (value.watchdogMs !== undefined && (!Number.isSafeInteger(value.watchdogMs) || (value.watchdogMs as number) <= 0))
    return false;
  if (value.synthetic !== undefined && value.synthetic !== true) return false;
  if (value.clears !== undefined) {
    if (!Array.isArray(value.clears) || value.clears.length === 0 || value.clears.length > 32) return false;
    if (!value.clears.every((kind) => typeof kind === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(kind))) return false;
  }
  return isValidDescriptorSceneAndPresentation(value);
}
