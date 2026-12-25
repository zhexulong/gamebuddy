export type AdapterSchemaIssue = Readonly<{
  path: string;
  code: string;
}>;

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const ACTION_ID = /^[a-z][a-z0-9_.-]{0,127}$/;
const QUERY_KIND = /^[a-z][a-z0-9_]{0,63}$/;
const POLICY_TAG = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_SCHEMA_DEPTH = 6;
const MAX_PROPERTIES = 64;
const MAX_ENUM_VALUES = 64;
const MAX_STRING_LIMIT = 65_536;
const MAX_ARRAY_ITEMS = 1024;

const ALLOWED_SCHEMA_KEYS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "resolvedAtExecution",
  "description",
]);
const OBSERVATION_KIND_KEYS = new Set(["kind", "parameters", "result"]);
const ADAPTER_LIMIT_KEYS = new Set(["maxConcurrentActions", "maxInputBytes"]);
const DESCRIPTOR_KEYS = new Set(["id", "version", "title", "description", "inputSchema", "resultSchema", "policyTags"]);

type SchemaContext = Readonly<{
  allowResolvedAtExecution: boolean;
  isPropertySchema: boolean;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function issue(path: string, code: string): AdapterSchemaIssue {
  return Object.freeze({ path, code });
}

function finiteInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum;
}

function validateStringKeywords(value: Record<string, unknown>, path: string, issues: AdapterSchemaIssue[]): void {
  const min = value.minLength;
  const max = value.maxLength;
  if (min !== undefined && !finiteInteger(min, 0, MAX_STRING_LIMIT))
    issues.push(issue(`${path}.minLength`, "adapter_schema_invalid_minLength"));
  if (max !== undefined && !finiteInteger(max, 0, MAX_STRING_LIMIT))
    issues.push(issue(`${path}.maxLength`, "adapter_schema_invalid_maxLength"));
  if (typeof min === "number" && typeof max === "number" && min > max)
    issues.push(issue(`${path}.minLength`, "adapter_schema_minLength_exceeds_maxLength"));
  if (value.enum === undefined) return;
  if (!Array.isArray(value.enum) || value.enum.length === 0 || value.enum.length > MAX_ENUM_VALUES) {
    issues.push(issue(`${path}.enum`, "adapter_schema_invalid_enum"));
    return;
  }
  if (value.enum.some((member) => typeof member !== "string" || member.length > 256))
    issues.push(issue(`${path}.enum`, "adapter_schema_invalid_enum_member"));
}

function validateNumberKeywords(value: Record<string, unknown>, path: string, issues: AdapterSchemaIssue[]): void {
  const min = value.minimum;
  const max = value.maximum;
  if (min !== undefined && (typeof min !== "number" || !Number.isFinite(min)))
    issues.push(issue(`${path}.minimum`, "adapter_schema_invalid_minimum"));
  if (max !== undefined && (typeof max !== "number" || !Number.isFinite(max)))
    issues.push(issue(`${path}.maximum`, "adapter_schema_invalid_maximum"));
  if (typeof min === "number" && typeof max === "number" && min > max)
    issues.push(issue(`${path}.minimum`, "adapter_schema_minimum_exceeds_maximum"));
}

function validateArrayKeywords(
  value: Record<string, unknown>,
  path: string,
  depth: number,
  context: SchemaContext,
  issues: AdapterSchemaIssue[],
): void {
  if (value.items === undefined) issues.push(issue(`${path}.items`, "adapter_schema_array_items_missing"));
  else validateSchema(value.items, `${path}.items`, depth + 1, { ...context, isPropertySchema: false }, issues);
  const min = value.minItems;
  const max = value.maxItems;
  if (min !== undefined && !finiteInteger(min, 0, MAX_ARRAY_ITEMS))
    issues.push(issue(`${path}.minItems`, "adapter_schema_invalid_minItems"));
  if (max !== undefined && !finiteInteger(max, 0, MAX_ARRAY_ITEMS))
    issues.push(issue(`${path}.maxItems`, "adapter_schema_invalid_maxItems"));
  if (typeof min === "number" && typeof max === "number" && min > max)
    issues.push(issue(`${path}.minItems`, "adapter_schema_minItems_exceeds_maxItems"));
}

function validateRequired(
  value: Record<string, unknown>,
  properties: Record<string, unknown>,
  path: string,
  issues: AdapterSchemaIssue[],
): void {
  if (value.required === undefined) return;
  if (
    !Array.isArray(value.required) ||
    value.required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))
  ) {
    issues.push(issue(`${path}.required`, "adapter_schema_required_invalid"));
    return;
  }
  if (new Set(value.required).size !== value.required.length)
    issues.push(issue(`${path}.required`, "adapter_schema_required_duplicated"));
}

function validateObjectKeywords(
  value: Record<string, unknown>,
  path: string,
  depth: number,
  context: SchemaContext,
  issues: AdapterSchemaIssue[],
): void {
  if (isRecord(value.properties)) {
    const properties = value.properties;
    const names = Object.keys(properties);
    if (names.length > MAX_PROPERTIES)
      issues.push(issue(`${path}.properties`, "adapter_schema_properties_limit_exceeded"));
    for (const name of names) {
      if (!SAFE_ID.test(name)) issues.push(issue(`${path}.properties.${name}`, "adapter_schema_property_name_invalid"));
      validateSchema(
        properties[name],
        `${path}.properties.${name}`,
        depth + 1,
        { ...context, isPropertySchema: true },
        issues,
      );
    }
    validateRequired(value, properties, path, issues);
  } else {
    issues.push(issue(`${path}.properties`, "adapter_schema_object_properties_missing"));
  }
  if (value.additionalProperties !== false)
    issues.push(issue(`${path}.additionalProperties`, "adapter_schema_additional_properties_must_be_false"));
}

function validateResolvedAtExecution(
  value: Record<string, unknown>,
  type: unknown,
  path: string,
  context: SchemaContext,
  issues: AdapterSchemaIssue[],
): void {
  if (value.resolvedAtExecution === undefined) return;
  if (
    typeof value.resolvedAtExecution !== "boolean" ||
    !context.allowResolvedAtExecution ||
    !context.isPropertySchema ||
    type === "object" ||
    type === "array"
  )
    issues.push(issue(`${path}.resolvedAtExecution`, "adapter_schema_resolved_at_execution_not_allowed_here"));
}

function validateSchemaKeywords(value: Record<string, unknown>, path: string, issues: AdapterSchemaIssue[]): void {
  for (const key of Object.keys(value)) {
    if (!ALLOWED_SCHEMA_KEYS.has(key)) issues.push(issue(`${path}.${key}`, "adapter_schema_key_not_supported"));
  }
  if (
    value.description !== undefined &&
    (typeof value.description !== "string" || value.description.length === 0 || value.description.length > 512)
  )
    issues.push(issue(`${path}.description`, "adapter_schema_description_invalid"));
}

function validateSchemaType(
  value: Record<string, unknown>,
  path: string,
  depth: number,
  context: SchemaContext,
  issues: AdapterSchemaIssue[],
): void {
  const type = value.type;
  if (type === "string") validateStringKeywords(value, path, issues);
  else if (type === "number" || type === "integer") validateNumberKeywords(value, path, issues);
  else if (type === "boolean") {
    // No additional constraints.
  } else if (type === "array") validateArrayKeywords(value, path, depth, context, issues);
  else if (type === "object") validateObjectKeywords(value, path, depth, context, issues);
  else issues.push(issue(`${path}.type`, "adapter_schema_type_not_supported"));
}

function validateSchema(
  value: unknown,
  path: string,
  depth: number,
  context: SchemaContext,
  issues: AdapterSchemaIssue[],
): void {
  if (depth > MAX_SCHEMA_DEPTH) {
    issues.push(issue(path, "adapter_schema_depth_limit_exceeded"));
    return;
  }
  if (!isRecord(value)) {
    issues.push(issue(path, "adapter_schema_must_be_object"));
    return;
  }
  validateSchemaKeywords(value, path, issues);
  validateSchemaType(value, path, depth, context, issues);
  validateResolvedAtExecution(value, value.type, path, context, issues);
}

function validateDescriptorKeys(value: Record<string, unknown>, path: string, issues: AdapterSchemaIssue[]): void {
  for (const key of Object.keys(value)) {
    if (!DESCRIPTOR_KEYS.has(key)) issues.push(issue(`${path}.${key}`, "adapter_action_descriptor_key_not_supported"));
  }
}

function validateDescriptorText(value: Record<string, unknown>, path: string, issues: AdapterSchemaIssue[]): void {
  if (typeof value.id !== "string" || !ACTION_ID.test(value.id))
    issues.push(issue(`${path}.id`, "adapter_action_id_invalid"));
  if (!finiteInteger(value.version, 1, Number.MAX_SAFE_INTEGER))
    issues.push(issue(`${path}.version`, "adapter_action_version_invalid"));
  if (typeof value.title !== "string" || value.title.length === 0 || value.title.length > 200)
    issues.push(issue(`${path}.title`, "adapter_action_title_invalid"));
  if (typeof value.description !== "string" || value.description.length === 0 || value.description.length > 2000)
    issues.push(issue(`${path}.description`, "adapter_action_description_invalid"));
  if (
    !Array.isArray(value.policyTags) ||
    value.policyTags.length > 16 ||
    value.policyTags.some((tag) => typeof tag !== "string" || !POLICY_TAG.test(tag))
  )
    issues.push(issue(`${path}.policyTags`, "adapter_action_policy_tags_invalid"));
}

function validateDescriptor(value: unknown, path: string, issues: AdapterSchemaIssue[]): void {
  if (!isRecord(value)) {
    issues.push(issue(path, "adapter_action_descriptor_must_be_object"));
    return;
  }
  validateDescriptorKeys(value, path, issues);
  validateDescriptorText(value, path, issues);
  validateSchema(
    value.inputSchema,
    `${path}.inputSchema`,
    0,
    { allowResolvedAtExecution: true, isPropertySchema: false },
    issues,
  );
  validateSchema(
    value.resultSchema,
    `${path}.resultSchema`,
    0,
    { allowResolvedAtExecution: false, isPropertySchema: false },
    issues,
  );
}

function validateActions(value: Record<string, unknown>, issues: AdapterSchemaIssue[]): void {
  if (!Array.isArray(value.actions)) {
    issues.push(issue("$.actions", "adapter_actions_must_be_array"));
    return;
  }
  if (value.actions.length > 256) issues.push(issue("$.actions", "adapter_actions_limit_exceeded"));
  const seen = new Set<string>();
  value.actions.forEach((action, index) => {
    const path = `$.actions[${index}]`;
    validateDescriptor(action, path, issues);
    if (!isRecord(action) || typeof action.id !== "string") return;
    if (seen.has(action.id)) issues.push(issue(`${path}.id`, "adapter_action_id_duplicated"));
    seen.add(action.id);
  });
}

function validateObservationKind(kind: unknown, path: string, seen: Set<string>, issues: AdapterSchemaIssue[]): void {
  if (!isRecord(kind)) {
    issues.push(issue(path, "adapter_observation_kind_must_be_object"));
    return;
  }
  for (const key of Object.keys(kind)) {
    if (!OBSERVATION_KIND_KEYS.has(key))
      issues.push(issue(`${path}.${key}`, "adapter_observation_kind_key_not_supported"));
  }
  if (typeof kind.kind !== "string" || !QUERY_KIND.test(kind.kind))
    issues.push(issue(`${path}.kind`, "adapter_observation_kind_invalid"));
  else if (seen.has(kind.kind)) issues.push(issue(`${path}.kind`, "adapter_observation_kind_duplicated"));
  else seen.add(kind.kind);
  validateSchema(
    kind.parameters,
    `${path}.parameters`,
    0,
    { allowResolvedAtExecution: false, isPropertySchema: false },
    issues,
  );
  validateSchema(
    kind.result,
    `${path}.result`,
    0,
    { allowResolvedAtExecution: false, isPropertySchema: false },
    issues,
  );
}

function validateObservationKindsArray(value: unknown, path: string, issues: AdapterSchemaIssue[]): void {
  if (!Array.isArray(value) || value.length > 64) {
    issues.push(issue(path, "adapter_observation_kinds_invalid"));
    return;
  }
  const seen = new Set<string>();
  value.forEach((kind, index) => validateObservationKind(kind, `${path}[${index}]`, seen, issues));
}

/** Validates observation kinds declared in the welcome payload. */
export function validateAdapterObservationKinds(value: unknown): readonly AdapterSchemaIssue[] {
  const issues: AdapterSchemaIssue[] = [];
  validateObservationKindsArray(value, "$.observationKinds", issues);
  return Object.freeze(issues);
}

function validateLimits(value: Record<string, unknown>, issues: AdapterSchemaIssue[]): void {
  const limits = value.limits;
  if (!isRecord(limits)) {
    issues.push(issue("$.limits", "adapter_limits_invalid"));
    return;
  }
  if (!(finiteInteger(limits.maxConcurrentActions, 1, 64) && finiteInteger(limits.maxInputBytes, 1, 1_048_576))) {
    issues.push(issue("$.limits", "adapter_limits_invalid"));
    return;
  }
  for (const key of Object.keys(limits)) {
    if (!ADAPTER_LIMIT_KEYS.has(key)) issues.push(issue(`$.limits.${key}`, "adapter_limits_key_not_supported"));
  }
}

/** Validates the Adapter-owned declaration subset; core owns the envelope and action receipt semantics. */
export function validateAdapterDeclaration(value: unknown): readonly AdapterSchemaIssue[] {
  if (!isRecord(value)) return Object.freeze([issue("$", "adapter_declaration_must_be_object")]);
  const issues: AdapterSchemaIssue[] = [];
  const allowed = new Set(["actions", "observationKinds", "limits"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(issue(`$.${key}`, "adapter_declaration_key_not_supported"));
  }
  validateActions(value, issues);
  if (value.observationKinds !== undefined)
    validateObservationKindsArray(value.observationKinds, "$.observationKinds", issues);
  if (value.limits !== undefined) validateLimits(value, issues);
  return Object.freeze(issues);
}

/** Validates the adapter-owned payload of one catalog.publish event. */
export function validateAdapterCatalogPublish(value: unknown): readonly AdapterSchemaIssue[] {
  if (!isRecord(value)) return Object.freeze([issue("$", "adapter_catalog_payload_must_be_object")]);
  const issues: AdapterSchemaIssue[] = [];
  const allowed = new Set(["catalogRevision", "actions", "limits"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(issue(`$.${key}`, "adapter_catalog_key_not_supported"));
  }
  if (!finiteInteger(value.catalogRevision, 1, Number.MAX_SAFE_INTEGER))
    issues.push(issue("$.catalogRevision", "adapter_catalog_revision_invalid"));
  validateActions(value, issues);
  validateLimits(value, issues);
  return Object.freeze(issues);
}

function validateDataObject(
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  path: string,
  issues: AdapterSchemaIssue[],
): void {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Array.isArray(schema.required)) {
    for (const name of schema.required) {
      if (typeof name === "string" && !Object.hasOwn(value, name))
        issues.push(issue(`${path}.${name}`, "adapter_data_required_missing"));
    }
  }
  for (const [name, child] of Object.entries(value)) {
    if (Object.hasOwn(properties, name)) validateAdapterData(properties[name], child, `${path}.${name}`, issues);
    else if (schema.additionalProperties === false)
      issues.push(issue(`${path}.${name}`, "adapter_data_additional_property"));
  }
}

function validateDataArray(
  schema: Record<string, unknown>,
  value: readonly unknown[],
  path: string,
  issues: AdapterSchemaIssue[],
): void {
  if (typeof schema.minItems === "number" && value.length < schema.minItems)
    issues.push(issue(path, "adapter_data_min_items"));
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
    issues.push(issue(path, "adapter_data_max_items"));
  if (schema.items !== undefined)
    value.forEach((member, index) => validateAdapterData(schema.items, member, `${path}[${index}]`, issues));
}

function validateDataPrimitive(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  issues: AdapterSchemaIssue[],
): void {
  const type = schema.type;
  if (type === "string") {
    if (typeof value !== "string") {
      issues.push(issue(path, "adapter_data_type_mismatch"));
      return;
    }
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      issues.push(issue(path, "adapter_data_min_length"));
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      issues.push(issue(path, "adapter_data_max_length"));
  } else if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) {
      issues.push(issue(path, "adapter_data_type_mismatch"));
      return;
    }
    if (typeof schema.minimum === "number" && value < schema.minimum) issues.push(issue(path, "adapter_data_minimum"));
    if (typeof schema.maximum === "number" && value > schema.maximum) issues.push(issue(path, "adapter_data_maximum"));
  } else if (type === "boolean" && typeof value !== "boolean") {
    issues.push(issue(path, "adapter_data_type_mismatch"));
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((member) => Object.is(member, value)))
    issues.push(issue(path, "adapter_data_enum_mismatch"));
}

/** Projects a declared action input schema into the model-facing execution input schema. */
export function adapterActionInputSchema(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  let next: Record<string, unknown> | undefined;
  if (properties !== undefined) {
    const relaxedProperties: Record<string, unknown> = {};
    for (const [name, property] of Object.entries(properties))
      relaxedProperties[name] = adapterActionInputSchema(property);
    next = { ...schema, properties: relaxedProperties };
    if (Array.isArray(schema.required)) {
      next.required = schema.required.filter((name) => {
        if (typeof name !== "string") return true;
        const property = properties[name];
        return !(isRecord(property) && property.resolvedAtExecution === true);
      });
    }
  }
  if (schema.type === "array" && schema.items !== undefined) {
    next ??= { ...schema };
    next.items = adapterActionInputSchema(schema.items);
  }
  return next ?? schema;
}

/** Validates action arguments, allowing required properties explicitly marked resolvedAtExecution to be omitted. */
export function validateAdapterActionArguments(
  schema: unknown,
  value: unknown,
  path = "$",
  issues: AdapterSchemaIssue[] = [],
): readonly AdapterSchemaIssue[] {
  return validateAdapterData(adapterActionInputSchema(schema), value, path, issues);
}

/** Validates one runtime value against a declared Adapter JSON Schema subset; declaration validity is checked separately. */
export function validateAdapterData(
  schema: unknown,
  value: unknown,
  path = "$",
  issues: AdapterSchemaIssue[] = [],
): readonly AdapterSchemaIssue[] {
  if (!isRecord(schema)) return Object.freeze([...issues, issue(path, "adapter_data_schema_invalid")]);
  if (schema.type === "object") {
    if (!isRecord(value)) issues.push(issue(path, "adapter_data_type_mismatch"));
    else validateDataObject(schema, value, path, issues);
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) issues.push(issue(path, "adapter_data_type_mismatch"));
    else validateDataArray(schema, value, path, issues);
  } else {
    validateDataPrimitive(schema, value, path, issues);
  }
  return Object.freeze([...issues]);
}
