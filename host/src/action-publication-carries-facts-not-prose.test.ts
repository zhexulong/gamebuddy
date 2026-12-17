import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isValidActionDescriptor, MAX_ARGUMENT_DESCRIPTION_LENGTH } from "./games/stardew/bridge/protocol.js";

/**
 * `a_publication_carries_facts_not_prose` — the Mod publishes what an action IS, and the Host owns every sentence a
 * model reads (ADR-0014).
 *
 * <p>
 * THE DEFECT THIS EXISTS FOR. Measured 2026-11-24 the Mod's publication began carrying a `description` for forty-eight
 * actions - prose about the model's experience of a tool - and the Host deleted its own copy, so the sentence sat on the
 * wrong side of the boundary and still existed twice for the other fifty-eight actions. Measured 2026-11-25 it came
 * back out: the publication carries the action's NAME (`label`), the kinds of thing it acts on (`targetKinds`), its
 * argument schema and the bounds on those arguments, and `game-tools.ts`'s `DECLARED_ACTION_TOOL_DESCRIPTIONS` carries
 * the sentence.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE ARTIFACT - the Mod's own output, regenerated and drift-gated against the Mod's exporter - so a
 * member added to the publication appears here without anyone editing this file. Two readings, because a name is a
 * choice and a LENGTH is a property:
 * </p>
 *
 * <ol>
 *   <li>Every action-level member is a declared FACT, with the reason it is the Mod's to publish. A new member is named
 *       and refused, and a declared member the artifact never publishes is refused too (a tolerance with nothing behind
 *       it).</li>
 *   <li>No action-level STRING is longer than {@link MAXIMUM_FACT_STRING_LENGTH}. This is the reading that survives a
 *       rename: the longest fact this publication carries today is 41 characters (a `nativeBinding`), while the shortest
 *       tool sentence it ever carried was 96, so prose cannot arrive under a name nobody thought to list.</li>
 * </ol>
 *
 * <p>
 * AND THE DOOR IT CAME IN BY. `description` was accepted by the wire's exact-key list and its validator required it
 * whenever a label was present, so a Mod publishing two of three facts made every hello_ack invalid. Both halves are
 * asserted here: a descriptor carrying that member is REFUSED, and a label without its target kinds is refused too.
 * </p>
 *
 * <p>
 * red-proof: add a `description` member to one action in `FarmhandActionPresentation.cs`, regenerate the artifact -> the
 *   member is named as prose the Mod may not publish, and the length reading names the action and the 1,437 characters.
 * red-proof: publish a 513-character argument description -> read the bound below, which is the Host's
 *   `MAX_ARGUMENT_DESCRIPTION_LENGTH`; measured 2026-11-25 `use_mine_ladder` carried 595 and that ONE descriptor refused
 *   the whole registration list at hello (`invalid_hello_ack`), so no tool mounted and no live session completed.
 * red-proof: re-admit `description` in `protocol.ts`'s `KNOWN_ACTION_DESCRIPTOR_KEYS` -> the escape-hatch assertion fails.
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

const SURFACE_PATH = join(
  repositoryRoot(HERE),
  "integrations",
  "stardew",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);

/** The longest fact string the publication carries today is 41 (`DiscreteColorPicker.getColorFromSelection`). */
const MAXIMUM_FACT_STRING_LENGTH = 128;

/**
 * Every member the action descriptor may carry, and WHY it is a fact the Mod owns rather than a sentence it does not.
 *
 * This is the publication's member vocabulary, not a per-action list: the artifact's population is the union over its
 * actions (all 106 are examined), so a member added to the record fails here by name until it is declared here with its
 * reason - which is the point, because the question a new member has to answer is exactly "is this a fact?".
 */
const FACT_MEMBERS: ReadonlyMap<string, string> = new Map([
  ["actionId", "the identity every wire frame, receipt and target id is keyed by"],
  ["identityVersion", "the version the identity's meaning is pinned at"],
  ["lifecycle", "whether the action is published, live-verified or experimental"],
  ["kind", "whether the action executes or only reads"],
  ["argumentSchema", "what the action accepts, per argument, with the bounds the Mod enforces"],
  ["outputFacts", "the fields the action's own receipt carries"],
  ["resourceTemplate", "the resources the action claims before it runs"],
  ["effect", "whether the action reads or writes"],
  ["postcondition", "what the Mod verifies before it reports success"],
  ["approach", "where the body must already stand"],
  ["targetFamily", "the snapshot family that supplies this action's targets"],
  ["nativeBinding", "the engine member the action drives"],
  ["synthetic", "that the effect happens without the counter a player would use"],
  ["effects", "what the action requires and what it changes, and the seam that observes each"],
  ["label", "what the action is CALLED - a name, not a sentence"],
  ["targetKinds", "the kinds of thing the action acts on"],
  [
    "clears",
    "the occupant words the action's own clearing declaration names; the Host derives the occupant->verb relation",
  ],
]);

type SurfaceAction = Readonly<Record<string, unknown>> & Readonly<{ actionId: string }>;

function publishedActions(): readonly SurfaceAction[] {
  const parsed = JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as Readonly<{
    schema?: unknown;
    actions?: readonly SurfaceAction[];
  }>;
  if (parsed.schema !== "gamebuddy-action-descriptors/v1" || !Array.isArray(parsed.actions))
    throw new Error("stardew_action_surface_artifact_invalid_shape");
  return parsed.actions;
}

type FactsReading = Readonly<{
  actions: number;
  members: number;
  longestFactString: Readonly<{ member: string; actionId: string; length: number; value: string }> | null;
  findings: readonly string[];
}>;

/**
 * The judgment as one function over the artifact, so the falsifier can drive it on purpose. `facts` arrives as the
 * declared vocabulary so an injection can add or remove a member without editing this reading.
 */
function factsReading(
  published: readonly SurfaceAction[],
  facts: ReadonlyMap<string, string> = FACT_MEMBERS,
): FactsReading {
  const findings: string[] = [];
  const present = new Set<string>();
  let longest: FactsReading["longestFactString"] = null;
  for (const action of published) {
    for (const [member, value] of Object.entries(action)) {
      present.add(member);
      if (!facts.has(member))
        findings.push(
          `${action.actionId}: publishes \`${member}\`, which is not a declared fact - the Mod publishes what the ` +
            `action IS (its name, the kinds it acts on, its arguments and their bounds), and every sentence a model ` +
            `reads is the Host's table`,
        );
      if (typeof value !== "string") continue;
      if (value.length > MAXIMUM_FACT_STRING_LENGTH)
        findings.push(
          `${action.actionId}: \`${member}\` is ${String(value.length)} characters (${JSON.stringify(value.slice(0, 60))}…) ` +
            `- no fact this publication carries is longer than ${String(MAXIMUM_FACT_STRING_LENGTH)}, so that is prose ` +
            `about the model's experience of the tool and belongs in the Host`,
        );
      if (longest === null || value.length > longest.length)
        longest = { member, actionId: action.actionId, length: value.length, value };
    }
  }
  for (const member of facts.keys())
    if (!present.has(member))
      findings.push(
        `the declared fact vocabulary names \`${member}\` and the artifact publishes it nowhere - a declaration with ` +
          `nothing behind it is a field every future reader has to re-justify`,
      );
  return Object.freeze({
    actions: published.length,
    members: present.size,
    longestFactString: longest,
    findings: Object.freeze(findings),
  });
}

function summaryLine(reading: FactsReading): string {
  const longest =
    reading.longestFactString === null
      ? "longest fact string none"
      : `longest fact string ${String(reading.longestFactString.length)} (${reading.longestFactString.member} on ` +
        `${reading.longestFactString.actionId})`;
  return (
    `actions examined ${String(reading.actions)} · action members ${String(reading.members)} · ${longest} · ` +
    `findings ${String(reading.findings.length)}`
  );
}

test("a_publication_carries_facts_not_prose: no action-level member is a sentence", (t) => {
  const published = publishedActions();
  const reading = factsReading(published);

  t.diagnostic(summaryLine(reading));

  assert.ok(published.length > 50, `blocked: the artifact published only ${String(published.length)} actions`);
  assert.ok(
    reading.members > 10,
    `blocked: the artifact's actions carry ${String(reading.members)} distinct members, which is not the descriptor`,
  );
  assert.notEqual(reading.longestFactString, null, "blocked: no action-level string was read at all");
  assert.deepEqual(reading.findings, [], reading.findings.join("\n"));

  t.diagnostic(
    `no action publishes a description: ${String(published.filter((action) => "description" in action).length)} of ` +
      `${String(published.length)}`,
  );
});

test("a_publication_carries_facts_not_prose: no argument sentence exceeds the Host's bound", (t) => {
  const published = publishedActions();
  const findings: string[] = [];
  let examined = 0;
  let longest: Readonly<{ actionId: string; argument: string; length: number }> | null = null;
  for (const action of published) {
    const schema = action.argumentSchema;
    if (typeof schema !== "object" || schema === null) continue;
    for (const [argument, entry] of Object.entries(schema as Readonly<Record<string, unknown>>)) {
      if (typeof entry !== "object" || entry === null) continue;
      const sentence = (entry as Readonly<Record<string, unknown>>).description;
      if (typeof sentence !== "string") continue;
      examined += 1;
      if (longest === null || sentence.length > longest.length)
        longest = { actionId: action.actionId, argument, length: sentence.length };
      if (sentence.length > MAX_ARGUMENT_DESCRIPTION_LENGTH)
        findings.push(
          `${action.actionId}.${argument}: ${String(sentence.length)} characters, over the ${String(MAX_ARGUMENT_DESCRIPTION_LENGTH)} ` +
            `the Host's \`isValidActionDescriptor\` admits - ONE such descriptor refuses the WHOLE registration list at ` +
            `hello (invalid_hello_ack), so the action's own sentence has to fit the Host's bound`,
        );
    }
  }

  t.diagnostic(
    `argument descriptions examined ${String(examined)} · longest ${longest === null ? "none" : `${String(longest.length)} (${longest.actionId}.${longest.argument})`} · ` +
      `bound ${String(MAX_ARGUMENT_DESCRIPTION_LENGTH)} · findings ${String(findings.length)}`,
  );
  assert.ok(examined > 60, `blocked: read only ${String(examined)} argument descriptions (72 published at 2026-11-25)`);
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("a_publication_carries_facts_not_prose: the wire refuses a sentence, and a label without its kinds", (t) => {
  const argumentsOf = [{ name: "text", type: "string" }];
  const facts = { arguments: argumentsOf, label: "Say one line", targetKinds: ["chat"] };

  assert.equal(isValidActionDescriptor(facts), true, "the two facts must be admissible together");

  // Condition: the member that left the type may not stay acceptable on the wire. `hasOnlyKeys` refuses it, which is the
  // one place the refusal names the member.
  assert.equal(
    isValidActionDescriptor({ ...facts, description: "Send one chat line." }),
    false,
    "a descriptor carrying `description` is admitted again: the Mod's publication carries facts, and a sentence a model " +
      "reads is the Host's table - a field removed from the shape but still accepted on the wire is the third spelling " +
      "of the same fact",
  );
  assert.equal(
    isValidActionDescriptor({ arguments: argumentsOf, label: "Say one line" }),
    false,
    "a label with no target kinds is admitted: the two facts are one declaration and travel together",
  );
  assert.equal(
    isValidActionDescriptor({ arguments: argumentsOf, targetKinds: ["chat"] }),
    false,
    "target kinds with no label are admitted: a fact about an action nothing can name",
  );
  t.diagnostic(
    "the wire: label+targetKinds admitted · `description` refused by the exact-key gate · a half pair refused",
  );
});

test("a_publication_carries_facts_not_prose: falsifier — a sentence, an undeclared member, a stale declaration", () => {
  const published = publishedActions();

  const control = factsReading(published);
  assert.deepEqual(control.findings, [], summaryLine(control));

  // The defect this gate exists for, in the shape it arrived: a sentence republished by the Mod.
  const sample = published[0];
  assert.ok(sample !== undefined, "the control must have an action to drift");
  const sentence = "x".repeat(MAXIMUM_FACT_STRING_LENGTH + 1);
  const prose = published.map((action) =>
    action.actionId === sample.actionId ? { ...action, description: `${sentence}` } : action,
  );
  const proseReading = factsReading(prose);
  assert.equal(proseReading.findings.length, 2, proseReading.findings.join("\n"));
  assert.match(proseReading.findings[0] ?? "", new RegExp(`^${sample.actionId}: publishes \`description\``, "u"));
  assert.match(proseReading.findings[1] ?? "", /that is prose about the model's experience of the tool/u);

  // A prose member under a name nobody listed: the length reading catches it without a name.
  const renamed = published.map((action) =>
    action.actionId === sample.actionId ? { ...action, hint: "x".repeat(MAXIMUM_FACT_STRING_LENGTH + 1) } : action,
  );
  const renamedReading = factsReading(renamed);
  assert.equal(renamedReading.findings.length, 2, renamedReading.findings.join("\n"));
  assert.match(renamedReading.findings[0] ?? "", /publishes `hint`, which is not a declared fact/u);
  assert.match(renamedReading.findings[1] ?? "", /`hint` is 129 characters/u);

  // A declaration with nothing behind it.
  const stale = new Map(FACT_MEMBERS);
  stale.set("caption", "a member the artifact no longer publishes");
  const staleReading = factsReading(published, stale);
  assert.equal(staleReading.findings.length, 1, staleReading.findings.join("\n"));
  assert.match(staleReading.findings[0] ?? "", /declared fact vocabulary names `caption`/u);
});
