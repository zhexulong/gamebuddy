import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  STARDEW_ACTION_ADAPTERS,
  STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS,
} from "./extensions/stardew/tools/action-registry.js";
import {
  createStardewActionTools,
  DECLARED_ACTION_TOOL_DESCRIPTIONS,
  type MoveCapableIntegration,
} from "./extensions/stardew/tools/game-tools.js";
import type {
  ActionRegistration,
  ActionRegistrationDescriptor,
  Scope,
  Snapshot,
} from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { presentationSentence } from "./action-tool-sentence.test-support.js";
import { readSourceShape } from "./test-support/source-shape.test-support.js";

/**
 * `a_tool_states_its_own_declaration` — a mounted tool's LABEL is the Mod's declaration, and the SENTENCE a model reads
 * is the Host's own table.
 *
 * <p>
 * THE BOUNDARY THIS HOLDS. The Mod publishes the facts an action owns - the name it is called, the kinds of thing it acts
 * on, its argument schema and their bounds; the Host owns every sentence a model reads. Measured 2026-11-24 the three
 * facts all lived in Host tables keyed by action id; measured 2026-11-24 (later) all three moved to the Mod; measured
 * 2026-11-25 the sentence came back, because prose about a model's experience of a tool is not a fact about the action
 * and moves for reasons the game knows nothing about (ADR-0014). The two facts the loop reads are still the
 * declaration's, and the sentence is `DECLARED_ACTION_TOOL_DESCRIPTIONS` beside the loop.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE ARTIFACT, read as data: every action in `action-surface.v1.json`, with the mounted tool set built
 * by the product's own `createStardewActionTools` over registrations made from that same artifact. The reading is exact in
 * BOTH directions, which is what makes it a gate rather than a checklist: an action on
 * `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS` that publishes no label fails by name (the loop has nothing to say about it),
 * and an action that publishes one without being on that list fails too (a fact on the wire that no mount reads is the
 * same defect from the other side). The mounted sentence is compared BYTE-EQUAL to the Host's row, which is what keeps
 * the sentence from drifting away from the table that is now its only authority.
 * </p>
 *
 * <p>
 * WHAT IT CANNOT SEE, SAID HERE. The adapter table (`action-registry.ts` `STARDEW_ACTION_ADAPTERS`) still declares a
 * label, a description and a `targetKinds` for every action, because `stardew_interaction_catalog` and
 * `stardew_search_interactions` print them and the text differs from the tool's own sentence. That is a named debt in
 * `action-registry.ts`, untouched here; for the forty-eight actions that publish their own kinds, the adapter entry is a
 * COPY, so the kinds it declares are compared with the published set here and a drift names both sides: the copy may not
 * disagree with the authority while it exists.
 * </p>
 *
 * red-proof: change one letter of a published label in `FarmhandActionPresentation.cs` and regenerate the artifact ->
 *   the mounted tool still says the old label, and this gate names that action and both readings.
 * red-proof: change one character of a sentence in `DECLARED_ACTION_TOOL_DESCRIPTIONS` -> the mounted tool carries the
 *   table's row byte-equal, so the drift is caught between the table and the declaration's mounted projection.
 * red-proof: delete one action's row from `FarmhandActionPresentation.cs` and regenerate -> the action is on the derived
 *   list and publishes nothing, so the gate names it instead of the loop quietly mounting nothing.
 * red-proof: give a descriptor a `description` member again -> the artifact derives it and this gate names the action,
 *   because an action-level sentence is what `action-publication-carries-facts-not-prose.test.ts` refuses outright.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The repository root, found by walking up to the directory that holds the generated action surface. */
function repositoryRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository_root_not_found:${start}`);
    directory = parent;
  }
}

const ROOT = repositoryRoot(HERE);
const SURFACE_PATH = join(
  ROOT,
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);
const GAME_TOOLS_PATH = join(ROOT, "host", "src", "extensions", "stardew", "tools", "game-tools.ts");

/** One action as the artifact publishes it, with the two fact members the Mod may omit. */
type SurfaceAction = Readonly<{
  actionId: string;
  identityVersion: number;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<
    Record<string, Readonly<{ type: string; enum?: readonly string[]; resolvedAtExecution?: boolean }>>
  >;
  effect?: "read" | "write";
  postcondition?: Readonly<{ name?: string }>;
  nativeBinding?: string;
  label?: string;
  targetKinds?: readonly string[];
  /** Read only to REFUSE it: an action-level sentence is what this boundary moved out of the Mod's publication. */
  description?: string;
}>;

function publishedSurface(): readonly SurfaceAction[] {
  const parsed = JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as Readonly<{
    schema?: unknown;
    actions?: readonly SurfaceAction[];
  }>;
  if (parsed.schema !== "gamebuddy-action-descriptors/v1" || !Array.isArray(parsed.actions))
    throw new Error("stardew_action_surface_artifact_invalid_shape");
  return parsed.actions;
}

/** The descriptor a `hello_ack` publishes for one artifact action, presentation included. */
function publishedDescriptor(action: SurfaceAction): ActionRegistrationDescriptor {
  return {
    arguments: Object.entries(action.argumentSchema ?? {}).map(([name, schema]) => ({
      name,
      type: schema.type,
      ...(schema.enum === undefined ? {} : { enum: schema.enum }),
    })),
    ...(action.effect === undefined ? {} : { effect: action.effect }),
    ...(action.postcondition?.name === undefined ? {} : { postcondition: { name: action.postcondition.name } }),
    ...(action.nativeBinding === undefined ? {} : { nativeBinding: action.nativeBinding }),
    ...(action.label === undefined ? {} : { label: action.label }),
    ...(action.targetKinds === undefined ? {} : { targetKinds: action.targetKinds }),
  };
}

function registrationsFrom(published: readonly SurfaceAction[]): readonly ActionRegistration[] {
  return published.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: action.actionId,
      identityVersion: action.identityVersion,
      lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
      kind: action.kind as ActionRegistration["kind"],
      descriptor: publishedDescriptor(action),
    }),
  );
}

const SCOPE: Scope = Object.freeze({
  integrationId: "stardew",
  saveId: "save_tool_presentation",
  worldId: "world_tool_presentation",
  playerId: "player_tool_presentation",
  companionId: "companion_tool_presentation",
});

function integrationFor(registrations: readonly ActionRegistration[]): MoveCapableIntegration {
  const capabilities = registrations
    .filter((registration) => registration.kind === "execution")
    .map((registration) => registration.actionId);
  const snapshot: Snapshot = {
    revision: 1,
    location: "Farm",
    tile: { x: 10, y: 15 },
    discoveryRadius: 6,
    stamina: 100,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities,
    catalogRevision: 1,
    enabledActionIds: capabilities,
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
  };
  return {
    scope: SCOPE,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session_tool_presentation",
      capabilities,
      catalogRevision: 1,
      enabledActionIds: capabilities,
      snapshot,
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: registrations,
    },
    async execute() {
      throw new Error("tool_presentation_gate_never_executes");
    },
    async cancel() {
      throw new Error("tool_presentation_gate_never_cancels");
    },
  } as unknown as MoveCapableIntegration;
}

/** What one mounted tool says about itself, which is the only thing this gate compares. */
type MountedPresentation = Readonly<{ label: string; description: string }>;

/** Every Game Action tool the product mounts for the artifact, keyed by the action the tool's own name names. */
function mountedPresentations(published: readonly SurfaceAction[]): ReadonlyMap<string, MountedPresentation> {
  const tools = createStardewActionTools(integrationFor(registrationsFrom(published)), undefined, () => {
    throw new Error("tool_presentation_gate_never_dispatches");
  });
  const known = new Set(published.map((action) => action.actionId));
  const mounted = new Map<string, MountedPresentation>();
  for (const tool of tools) {
    if (!tool.name.startsWith("stardew_")) continue;
    const actionId = tool.name.slice("stardew_".length);
    if (!known.has(actionId)) continue;
    if (mounted.has(actionId)) throw new Error(`two_mounted_tools_for_one_action:${actionId}`);
    mounted.set(actionId, Object.freeze({ label: tool.label, description: tool.description }));
  }
  return mounted;
}

type PresentationReading = Readonly<{
  examined: number;
  publishing: number;
  /** One line per action that breaks the claim, naming the action and both readings. */
  findings: readonly string[];
}>;

/**
 * The judgment, as one function over the readings, so the falsifier can drive it on purpose: the population is the
 * artifact, the mounted text is the product's own tool set, and the derived list is the registry's own declaration.
 */
function presentationReading(
  published: readonly SurfaceAction[],
  mounted: ReadonlyMap<string, MountedPresentation>,
  derivedIds: readonly string[] = STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS,
  adapterTargetKinds: ReadonlyMap<string, readonly string[]> = new Map(
    STARDEW_ACTION_ADAPTERS.map((adapter) => [adapter.actionId, adapter.targetKinds]),
  ),
  sentences: Readonly<Record<string, string>> = DECLARED_ACTION_TOOL_DESCRIPTIONS,
): PresentationReading {
  const derived = new Set(derivedIds);
  const findings: string[] = [];
  let publishing = 0;
  for (const action of published) {
    // A sentence is not a member of the publication any more, so a published one is the boundary being crossed rather
    // than a field this gate would compare.
    if (action.description !== undefined)
      findings.push(
        `${action.actionId}: the publication carries an action-level \`description\`, which is the Host's prose - the ` +
          `Mod publishes the action's name and its target kinds and no sentence a model reads`,
      );
    const declared = action.label !== undefined || action.targetKinds !== undefined;
    if (!declared) {
      if (derived.has(action.actionId))
        findings.push(
          `${action.actionId}: on STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS and publishes no label/targetKinds, ` +
            `so the one mount that projects its declaration has nothing to say about it`,
        );
      continue;
    }
    publishing += 1;
    if (action.label === undefined || action.targetKinds === undefined) {
      findings.push(
        `${action.actionId}: publishes part of its facts (label=${String(action.label !== undefined)}, ` +
          `targetKinds=${String(action.targetKinds !== undefined)}) - the two are one declaration and travel together`,
      );
      continue;
    }
    // A published label no mount reads is the same defect seen from the other side: the fact exists on the wire and the
    // tool the model is handed does not carry it, so nothing holds the two to each other.
    if (!derived.has(action.actionId)) {
      findings.push(
        `${action.actionId}: publishes a label and is not on STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS, so no mount reads it`,
      );
      continue;
    }
    const tool = mounted.get(action.actionId);
    if (tool === undefined) {
      findings.push(`${action.actionId}: publishes a presentation and mounts no tool, so nothing carries it`);
      continue;
    }
    if (tool.label !== action.label)
      findings.push(
        `${action.actionId}: the mounted tool's label is ${JSON.stringify(tool.label)} while the declaration publishes ` +
          `${JSON.stringify(action.label)}`,
      );
    // The sentence is the HOST's now, so the mounted tool must carry the Host's row byte-equal: a description that drifted
    // from the table would be a second sentence about the same action with no authority behind it.
    const sentence = sentences[action.actionId];
    if (sentence === undefined) {
      findings.push(`${action.actionId}: mounts a tool and the Host's sentence table has no row for it`);
      continue;
    }
    if (tool.description !== sentence)
      findings.push(
        `${action.actionId}: the mounted tool's description is not the Host table's row ` +
          `(${String(tool.description.length)} characters mounted, ${String(sentence.length)} in the table)`,
      );
    const adapterKinds = adapterTargetKinds.get(action.actionId);
    if (adapterKinds === undefined) {
      findings.push(
        `${action.actionId}: publishes targetKinds and the Host adapter table has no entry to compare with`,
      );
      continue;
    }
    if (adapterKinds.join(",") !== action.targetKinds.join(","))
      findings.push(
        `${action.actionId}: the declaration publishes targetKinds [${action.targetKinds.join(", ")}] while the Host ` +
          `adapter table restates [${adapterKinds.join(", ")}] - the adapter's copy may not disagree with the authority`,
      );
  }
  return Object.freeze({ examined: published.length, publishing, findings: Object.freeze(findings) });
}

function summaryLine(reading: PresentationReading): string {
  return (
    `actions examined ${String(reading.examined)} · publishing a label ${String(reading.publishing)} · ` +
    `publishing none ${String(reading.examined - reading.publishing)} · findings ${String(reading.findings.length)}`
  );
}

test("a_tool_states_its_own_declaration: its label and sentence are the descriptor's, not a name in a Host file", (t) => {
  const published = publishedSurface();
  const mounted = mountedPresentations(published);
  const reading = presentationReading(published, mounted);

  t.diagnostic(summaryLine(reading));

  // A population that measured nothing agrees with itself, and a reading whose arithmetic does not close is measuring a
  // subset: both are blocked rather than green.
  assert.ok(published.length > 50, `blocked: the artifact published only ${String(published.length)} actions`);
  assert.ok(mounted.size > 50, `blocked: the product mounted only ${String(mounted.size)} action tools`);
  assert.ok(
    STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS.length > 0,
    "blocked: the registry declares no descriptor-derived action, so this gate has nothing holding the loop to account",
  );
  assert.equal(
    reading.publishing,
    STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS.length,
    `${summaryLine(reading)}: the actions that publish a label must be exactly the actions whose tool reads one - ` +
      `the derived list has ${String(STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS.length)} members`,
  );

  assert.deepEqual(reading.findings, [], reading.findings.join("\n"));

  t.diagnostic(
    `descriptor-derived actions: ${String(STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS.length)} · ` +
      `actions that publish no label: ${String(reading.examined - reading.publishing)} (their tool is still ` +
      `written in its own mount block)`,
  );
});

test("a_tool_states_its_own_declaration: the deleted Host table is gone and the sentence is the Host's", (t) => {
  // The other half of "not from a name in a Host file": the table that held the label AND the sentence is deleted, and the
  // two halves now come from where they are owned. A token read, on the collapsed shape, because the formatter may break
  // the line a name sits on and the claim is about the name rather than the layout.
  const shape = readSourceShape(GAME_TOOLS_PATH).shape;
  assert.equal(
    shape.includes("DECLARED_ACTION_TOOL_PRESENTATION"),
    false,
    "DECLARED_ACTION_TOOL_PRESENTATION is back in game-tools.ts: the label is the Mod's declaration now " +
      "(`FarmhandActionPresentation.cs`) and the sentence is `DECLARED_ACTION_TOOL_DESCRIPTIONS`, so a third table keyed " +
      "by action id is a copy",
  );
  // The mount reads the declaration for the FACT and the Host's table for the SENTENCE. Named as the two lines the loop
  // must carry, so a mount that reintroduces its own text fails here by name.
  assert.ok(
    shape.includes("label: descriptor.label"),
    "the descriptor-derived mount loop no longer reads `label: descriptor.label`, so it is stating a label the Mod did " +
      "not declare",
  );
  assert.ok(
    shape.includes("description: DECLARED_ACTION_TOOL_DESCRIPTIONS[actionId]"),
    "the descriptor-derived mount loop no longer reads its sentence from `DECLARED_ACTION_TOOL_DESCRIPTIONS`, so the " +
      "one place a model-facing sentence is written is no longer the one place the loop reads",
  );
  // And the member that left may not come back through the descriptor: a loop that read `descriptor.description` again
  // would make the Mod's publication carry prose, which is the defect this boundary exists to prevent.
  assert.equal(
    shape.includes("descriptor.description"),
    false,
    "game-tools.ts reads `descriptor.description` again: the Mod's publication carries FACTS, and a sentence a model reads " +
      "is the Host's table",
  );
  t.diagnostic(
    "game-tools.ts: DECLARED_ACTION_TOOL_PRESENTATION absent · label from the descriptor · sentence from the Host table",
  );
});

test("a_tool_states_its_own_declaration: falsifier — a moved label, a missing row, an unread family", () => {
  const published = publishedSurface();
  const mounted = mountedPresentations(published);

  // Control: the real tree explains every member, so each red below is the injection and not the tree.
  const control = presentationReading(published, mounted);
  assert.deepEqual(control.findings, [], summaryLine(control));
  assert.equal(control.publishing, STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS.length);

  // The finding this gate exists for: a declaration whose text the mounted tool does not carry (the shape a one-letter
  // edit in the Mod and a stale artifact produce).
  const drifted = new Map(mounted);
  const sample = published.find((action) => action.label !== undefined);
  assert.ok(sample !== undefined, "the control must have a publishing action to drift");
  assert.ok(sample.label !== undefined, "the control's sample must publish a label");
  const sampleSentence =
    DECLARED_ACTION_TOOL_DESCRIPTIONS[sample.actionId as keyof typeof DECLARED_ACTION_TOOL_DESCRIPTIONS];
  drifted.set(sample.actionId, {
    label: `${sample.label}x`,
    description: sampleSentence,
  });
  const driftedReading = presentationReading(published, drifted);
  assert.equal(driftedReading.findings.length, 1);
  assert.match(driftedReading.findings[0] ?? "", new RegExp(`^${sample.actionId}: the mounted tool's label`, "u"));

  // A sentence that drifted from the Host's table: the table is the sentence's only authority, so a mounted tool that
  // says something else is a second sentence nobody declared.
  const sentenceDrift = new Map(mounted);
  sentenceDrift.set(sample.actionId, {
    label: sample.label,
    description: `${sampleSentence}x`,
  });
  const sentenceReading = presentationReading(published, sentenceDrift);
  assert.equal(sentenceReading.findings.length, 1);
  assert.match(sentenceReading.findings[0] ?? "", /the mounted tool's description is not the Host table's row/u);

  // A sentence published on the MOD side again: the member this boundary removed, injected into the artifact.
  const proseDrift = published.map((action) =>
    action.actionId === sample.actionId ? { ...action, description: "a sentence a model reads" } : action,
  );
  const proseReading = presentationReading(proseDrift, mounted);
  assert.equal(proseReading.findings.length, 1);
  assert.match(proseReading.findings[0] ?? "", /carries an action-level `description`/u);

  // A row the Mod forgot: the action is on the derived list, publishes nothing, and the loop mounts nothing for it.
  const withoutRow = published.map((action) =>
    action.actionId === sample.actionId
      ? {
          actionId: action.actionId,
          identityVersion: action.identityVersion,
          lifecycle: action.lifecycle,
          kind: action.kind,
        }
      : action,
  );
  const missingReading = presentationReading(withoutRow, mounted);
  assert.deepEqual(missingReading.findings, [
    `${sample.actionId}: on STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS and publishes no label/targetKinds, so the one mount that projects its declaration has nothing to say about it`,
  ]);

  // A fact on the wire that no mount reads: publish a label for an action nobody mounts, and the claim is called what it
  // is rather than passing because the tool happens to exist elsewhere.
  const unpublished = [...published, { ...sample, actionId: "an_action_no_mount_reads" }];
  const unread = presentationReading(unpublished, mounted);
  assert.deepEqual(unread.findings, [
    "an_action_no_mount_reads: publishes a label and is not on STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS, so no mount reads it",
  ]);

  // The adapter's restated kinds may not disagree with the authority while the copy exists.
  const adapters = new Map<string, readonly string[]>(
    STARDEW_ACTION_ADAPTERS.map((adapter) => [adapter.actionId, adapter.targetKinds]),
  );
  adapters.set(sample.actionId, ["not_the_published_kind"]);
  const kindsReading = presentationReading(published, mounted, STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS, adapters);
  assert.equal(kindsReading.findings.length, 1);
  assert.match(kindsReading.findings[0] ?? "", /targetKinds.*adapter/u);
});

/**
 * A CALLER THAT MAY OMIT AN ARGUMENT IS NEVER TOLD TO COPY IT FROM A FAMILY.
 *
 * The action surface's own `resolvedAtExecution` is the authority: a description that still says an argument "must be
 * copied" from a target family asks the model to wait for a reading the executor never needs, and the model walks into
 * danger to satisfy prose. The check is over the mounted sentence and the artifact's argument schema, not a list of
 * actions: any action whose argument declares `resolvedAtExecution` must not describe that argument as required from
 * a family or tool list.
 */
function resolutionFindings(
  published: readonly SurfaceAction[],
  mounted: ReadonlyMap<string, MountedPresentation>,
): readonly string[] {
  const findings: string[] = [];
  const demandsCopy = /must be copied|must be read from|must be taken from|is the number from|copy (?:it )?from/u;
  for (const action of published) {
    const sentence = mounted.get(action.actionId)?.description;
    if (sentence === undefined) continue;
    for (const [name, schema] of Object.entries(action.argumentSchema ?? {})) {
      if (schema.resolvedAtExecution !== true) continue;
      for (const clause of sentence.split(/(?<=[.;])\s+/u)) {
        if (clause.includes(name) && demandsCopy.test(clause))
          findings.push(`${action.actionId}.${name}: ${clause.trim()}`);
      }
    }
  }
  return findings;
}

test("a_resolved_at_execution_argument_is_never_described_as_one_the_caller_must_copy", () => {
  const published = publishedSurface();
  const mounted = mountedPresentations(published);
  const findings = resolutionFindings(published, mounted);
  assert.deepEqual(findings, [], findings.join("\n"));

  const sample = published.find((action) =>
    Object.values(action.argumentSchema ?? {}).some((schema) => schema.resolvedAtExecution === true),
  );
  assert.ok(sample !== undefined, "blocked: no published argument declares resolvedAtExecution");
  const name = Object.entries(sample.argumentSchema ?? {}).find(
    ([, schema]) => schema.resolvedAtExecution === true,
  )?.[0];
  assert.ok(name !== undefined);
  const original = mounted.get(sample.actionId);
  assert.ok(original !== undefined);
  const injected = new Map(mounted);
  injected.set(sample.actionId, {
    label: original.label,
    description: `${original.description} ${name} must be copied from the family.`,
  });
  assert.equal(resolutionFindings(published, injected).length, 1, "a description demanding a copy must be named");
});

test("the presentation sentence reader is independent of the formatter's line breaks and indentation", () => {
  const oneLine =
    'export const DECLARED_ACTION_TOOL_DESCRIPTIONS = Object.freeze({ express_emote: "Wave at someone.", move_to_tile: "Move." });';
  assert.equal(presentationSentence(oneLine, "express_emote"), "Wave at someone.");
  assert.equal(presentationSentence(oneLine, "move_to_tile"), "Move.");
  const wrapped = [
    "export const DECLARED_ACTION_TOOL_DESCRIPTIONS = Object.freeze({",
    "  express_emote:",
    '    "Wave at someone.",',
    "  move_to_tile:",
    '    "Move.",',
    "});",
  ].join("\n");
  assert.equal(presentationSentence(wrapped, "express_emote"), "Wave at someone.");
  assert.equal(presentationSentence(wrapped, "move_to_tile"), "Move.");
});
