import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { TERMINAL_EXECUTION_STATES } from "../terminal-execution-states.generated.js";
import { validateAdapterCatalogPublish } from "./adapter-schema.js";
import { GAME_ADAPTER_PROTOCOL, GameAdapterValidators } from "./contract.js";

const REPO_ROOT = new URL("../../../", import.meta.url);
const ACTION_SURFACE_PATH = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const RECEIPT_CORPUS_PATH = "host/src/test-fixtures/stardew-live-receipts.json";

type SourceArgument = Readonly<{
  type: string;
  description?: string;
  resolvedAtExecution?: boolean;
  minimum?: number;
  maximum?: number;
  enum?: readonly string[];
  minLength?: number;
  maxLength?: number;
}>;

type SourceAction = Readonly<{
  actionId: string;
  identityVersion: number;
  lifecycle: string;
  kind: string;
  argumentSchema: Readonly<Record<string, SourceArgument>>;
  outputFacts: Readonly<Record<string, string>>;
  effect: string;
}>;

type SourceReceipt = Readonly<{
  fromRun: string;
  actionId: string;
  state: string;
  reasonCode: string;
  evidence: Readonly<Record<string, string>>;
}>;

type ProjectedAction = Readonly<{
  id: string;
  inputSchema: Readonly<{ properties?: Record<string, { resolvedAtExecution?: boolean }> }>;
  resultSchema?: Readonly<{ properties?: Record<string, unknown> }>;
  [key: string]: unknown;
}>;

type ProjectedCatalog = Readonly<{
  actions: readonly ProjectedAction[];
  [key: string]: unknown;
}>;

function projectArgument(source: SourceArgument): Record<string, unknown> {
  if (source.type === "destination_selector") {
    return {
      type: "object",
      description: "Stardew destination selector: kind=label with label, or kind=ref with ref handle.",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["label", "ref"] },
        label: { type: "string", minLength: 1, maxLength: 128 },
        ref: { type: "string", minLength: 1, maxLength: 128 },
      },
    };
  }
  return { ...source };
}

function projectOutputFact(type: string): Record<string, unknown> {
  if (type === "string") return { type: "string", minLength: 1, maxLength: 512 };
  if (type === "integer") return { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
  if (type === "boolean") return { type: "boolean" };
  if (type === "destination_arrival")
    return {
      type: "object",
      additionalProperties: false,
      required: ["type", "canonicalValue"],
      properties: {
        type: { type: "string", enum: ["destination_arrival"] },
        canonicalValue: { type: "string", minLength: 1, maxLength: 128 },
      },
    };
  if (type === "destination_selector") return projectArgument({ type });
  throw new Error(`output_fact_type_not_supported:${type}`);
}

function projectResultSchema(action: SourceAction): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries(action.outputFacts).map(([name, type]) => [name, projectOutputFact(type)]),
    ),
  };
}

function projectCatalog(actions: readonly SourceAction[]): ProjectedCatalog {
  return {
    catalogRevision: 1,
    actions: actions.map((action) => ({
      id: action.actionId,
      version: action.identityVersion,
      title: action.actionId,
      description: `${action.effect} Stardew action ${action.actionId} (${action.lifecycle}/${action.kind})`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(
          Object.entries(action.argumentSchema).map(([name, schema]) => [name, projectArgument(schema)]),
        ),
      },
      resultSchema: projectResultSchema(action),
      policyTags: [action.effect],
    })),
    limits: { maxConcurrentActions: 1, maxInputBytes: 65_536 },
  };
}

function resolvedAtExecutionNames(properties: Record<string, { resolvedAtExecution?: boolean }> | undefined): string[] {
  return Object.entries(properties ?? {})
    .filter(([, schema]) => schema.resolvedAtExecution === true)
    .map(([name]) => name)
    .sort();
}

function catalogProjectionFindings(actions: readonly SourceAction[], projected: ProjectedCatalog): string[] {
  const findings = validateAdapterCatalogPublish(projected).map((issue) => `${issue.path}: ${issue.code}`);
  const projectedById = new Map(projected.actions.map((action) => [action.id, action]));
  for (const action of actions) {
    const candidate = projectedById.get(action.actionId);
    if (candidate === undefined) {
      findings.push(`${action.actionId}: missing from projected catalog`);
      continue;
    }
    const expected = resolvedAtExecutionNames(action.argumentSchema);
    const actual = resolvedAtExecutionNames(candidate.inputSchema.properties);
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      findings.push(
        `${action.actionId}: lost resolvedAtExecution declarations (${expected.join(",")} -> ${actual.join(",")})`,
      );
    const expectedOutput = Object.keys(action.outputFacts).sort();
    const actualOutput = Object.keys(candidate.resultSchema?.properties ?? {}).sort();
    if (JSON.stringify(actualOutput) !== JSON.stringify(expectedOutput))
      findings.push(
        `${action.actionId}: lost outputFacts declarations (${expectedOutput.join(",")} -> ${actualOutput.join(",")})`,
      );
  }
  return findings;
}

test("all Stardew execution actions compile through the production adapter catalog validator", (t) => {
  const surface = JSON.parse(readFileSync(new URL(ACTION_SURFACE_PATH, REPO_ROOT), "utf8")) as {
    actions: readonly SourceAction[];
  };
  const executionActions = surface.actions.filter((action) => action.kind === "execution");
  assert.ok(executionActions.length > 0, "the action surface evaluates a non-empty execution population");
  const catalog = projectCatalog(executionActions);
  const findings = catalogProjectionFindings(executionActions, catalog);
  assert.deepEqual(findings, [], `Stardew action surface failed adapter catalog validation: ${findings.join("; ")}`);
  assert.deepEqual(
    catalog.actions.map((action) => action.id),
    executionActions.map((action) => action.actionId),
  );
  t.diagnostic(
    `authority_action_surface: ${executionActions.length} execution actions, ${catalog.actions.length} projected, ${findings.length} findings`,
  );
});

test("authority catalog gate names an invalid action schema and a dropped resolvedAtExecution declaration", () => {
  const surface = JSON.parse(readFileSync(new URL(ACTION_SURFACE_PATH, REPO_ROOT), "utf8")) as {
    actions: readonly SourceAction[];
  };
  const executionActions = surface.actions.filter((action) => action.kind === "execution");
  const invalid = structuredClone(projectCatalog(executionActions));
  const first = invalid.actions[0] as { inputSchema: { properties: Record<string, Record<string, unknown>> } };
  first.inputSchema.properties.__mutated = { type: "any" };
  const invalidFindings = catalogProjectionFindings(executionActions, invalid);
  assert.equal(
    invalidFindings.some((finding) => finding.includes("adapter_schema_type_not_supported")),
    true,
    `invalid schema must be named by the authority gate, saw ${JSON.stringify(invalidFindings)}`,
  );

  const dropped = structuredClone(projectCatalog(executionActions));
  const actionWithResolution = dropped.actions.find(
    (action) => resolvedAtExecutionNames(action.inputSchema.properties).length > 0,
  );
  if (actionWithResolution === undefined)
    assert.fail("the action surface still declares resolvedAtExecution parameters");
  for (const schema of Object.values(actionWithResolution.inputSchema.properties ?? {}))
    delete schema.resolvedAtExecution;
  const droppedFindings = catalogProjectionFindings(executionActions, dropped);
  assert.equal(
    droppedFindings.some((finding) => finding.includes("lost resolvedAtExecution declarations")),
    true,
    `dropped resolvedAtExecution must be named, saw ${JSON.stringify(droppedFindings)}`,
  );

  const droppedOutput = structuredClone(projectCatalog(executionActions));
  const outputAction = droppedOutput.actions.find(
    (action) =>
      Object.keys(executionActions.find((source) => source.actionId === action.id)?.outputFacts ?? {}).length > 0,
  );
  assert.ok(outputAction?.resultSchema?.properties, "the action surface declares outputFacts");
  const outputFact = Object.keys(outputAction.resultSchema.properties)[0];
  assert.ok(outputFact);
  delete outputAction.resultSchema.properties[outputFact];
  const outputFindings = catalogProjectionFindings(executionActions, droppedOutput);
  assert.match(
    outputFindings.join("\n"),
    /lost outputFacts declarations/u,
    `dropped outputFacts must be named, saw ${JSON.stringify(outputFindings)}`,
  );
});

const RECEIPT_FIELD_PROJECTION = Object.freeze({
  actionId: "action.receipt.payload.actionId",
  state: "action.receipt.payload.status",
  reasonCode: "action.receipt.payload.code",
  evidence: "action.receipt.payload.evidence",
});

const RECEIPT_METADATA_FIELDS = Object.freeze({
  fromRun: "harvest_run_provenance_not_a_Mod_receipt_field",
});

function receiptProjectionFindings(receipts: readonly SourceReceipt[]): string[] {
  const findings: string[] = [];
  for (const [index, receipt] of receipts.entries()) {
    for (const key of Object.keys(receipt)) {
      if (!(key in RECEIPT_FIELD_PROJECTION) && !(key in RECEIPT_METADATA_FIELDS))
        findings.push(`${index}: unclassified receipt field ${key}`);
    }
    if (!TERMINAL_EXECUTION_STATES.includes(receipt.state as (typeof TERMINAL_EXECUTION_STATES)[number]))
      findings.push(`${index}: state ${receipt.state} is not a terminal execution state`);
    const wire = {
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "action.receipt",
      requestId: `evt_corpus_${index}`,
      replyTo: `req_corpus_${index}`,
      payload: {
        actionId: receipt.actionId,
        actionVersion: 1,
        catalogRevision: 1,
        actionIdempotencyKey: `corpus_${index}`,
        status: receipt.state,
        evidence: receipt.evidence,
        worldRevision: 0,
        ...(receipt.reasonCode.length === 0 ? {} : { code: receipt.reasonCode }),
      },
    };
    if (!GameAdapterValidators.ActionReceipt.Check(wire))
      findings.push(`${index}: action.receipt schema rejected ${receipt.actionId}`);
    const payload = (wire as { payload: { actionId: string; status: string; code?: string; evidence: unknown } })
      .payload;
    if (payload.actionId !== receipt.actionId) findings.push(`${index}: actionId changed`);
    if (payload.status !== receipt.state) findings.push(`${index}: state changed`);
    if (receipt.reasonCode.length > 0 && payload.code !== receipt.reasonCode)
      findings.push(`${index}: reasonCode changed`);
    if (JSON.stringify(payload.evidence) !== JSON.stringify(receipt.evidence))
      findings.push(`${index}: evidence changed`);
  }
  return findings;
}

test("full Stardew live receipt corpus maps into production action.receipt without silent loss", (t) => {
  const corpus = JSON.parse(readFileSync(new URL(RECEIPT_CORPUS_PATH, REPO_ROOT), "utf8")) as {
    receipts: readonly SourceReceipt[];
  };
  assert.ok(corpus.receipts.length > 0, "receipt corpus examines a non-empty real population");
  const findings = receiptProjectionFindings(corpus.receipts);
  assert.deepEqual(findings, [], `real Stardew receipt corpus projection failed: ${findings.join("; ")}`);
  const sourceFields = new Set(corpus.receipts.flatMap((receipt) => Object.keys(receipt)));
  t.diagnostic(
    `authority_receipt_corpus: ${corpus.receipts.length} real receipts, ${sourceFields.size} source fields, ${Object.keys(RECEIPT_METADATA_FIELDS).length} classified metadata field(s), ${findings.length} findings`,
  );
});

test("authority receipt gate requires a positive catalogRevision on projected action receipts", () => {
  const wire = (catalogRevision: number | undefined) => ({
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "action.receipt",
    requestId: "evt_catalog_revision",
    replyTo: "req_catalog_revision",
    payload: {
      actionId: "probe_move",
      actionVersion: 1,
      actionIdempotencyKey: "act_catalog_revision",
      status: "succeeded",
      worldRevision: 1,
      ...(catalogRevision === undefined ? {} : { catalogRevision }),
    },
  });
  assert.equal(GameAdapterValidators.ActionReceipt.Check(wire(1)), true);
  assert.equal(GameAdapterValidators.ActionReceipt.Check(wire(undefined)), false);
  assert.equal(GameAdapterValidators.ActionReceipt.Check(wire(0)), false);
});

test("authority receipt gate names an unclassified real field and an unknown terminal state", () => {
  const corpus = JSON.parse(readFileSync(new URL(RECEIPT_CORPUS_PATH, REPO_ROOT), "utf8")) as {
    receipts: readonly SourceReceipt[];
  };
  const sample = corpus.receipts[0];
  assert.ok(sample !== undefined, "receipt corpus has at least one receipt");
  const tampered = [
    { ...sample, mysteryField: "silent-loss" } as unknown as SourceReceipt,
    { ...sample, state: "not_a_terminal_state" } as SourceReceipt,
  ];
  const findings = receiptProjectionFindings(tampered);
  assert.equal(
    findings.some((finding) => finding.includes("unclassified receipt field mysteryField")),
    true,
  );
  assert.equal(
    findings.some((finding) => finding.includes("not_a_terminal_state is not a terminal execution state")),
    true,
  );
});
