// red-proof: history `multiplayer-loop-cf23f2ae` called
//   `stardew_observe({ select: [{ limit: 64, x: { from: 48, to: 58 }, y: { from: 13, to: 34 } }] })`
// and Pi's agent loop refused it before this tool ran - `select.0.limit: schema is false · select.0: must not have
// additional properties` - because `limit` is a SIBLING of `select`, not a key of a condition. Nothing the model could
// read said so, so a plausible guess cost a turn and the only correction it got was the SDK's generic sentence.
import assert from "node:assert/strict";
import test from "node:test";

import { Compile } from "typebox/compile";
import { Convert } from "typebox/value";

import { createStardewObservationTools } from "./games/stardew/tools/game-tools.js";

/** The call the history made, verbatim: a row cap written INSIDE the condition it was meant to sit beside. */
const HER_CALL = Object.freeze({
  select: Object.freeze([
    Object.freeze({ limit: 64, x: Object.freeze({ from: 48, to: 58 }), y: Object.freeze({ from: 13, to: 34 }) }),
  ]),
});

/** The observation tool as this factory publishes it, read from the factory rather than described here. */
function observeTool(): {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (...args: readonly unknown[]) => Promise<{ content: readonly { text: string }[]; details: unknown }>;
} {
  const tools = createStardewObservationTools(
    { state: { connected: false, snapshot: null, latestReasonCode: null } } as never,
    undefined,
    undefined,
  );
  const observe = (tools as unknown as readonly { name: string }[]).find((tool) => tool.name === "stardew_observe");
  assert.ok(observe !== undefined, "stardew_observe is published by this factory");
  return observe as never;
}

/** The keys ONE `select` condition declares, taken from the schema the model is handed rather than written here. */
function conditionKeys(observe: ReturnType<typeof observeTool>): readonly string[] {
  const select = (observe.parameters.properties as Record<string, { items?: { properties?: object } }>).select;
  return Object.keys(select?.items?.properties ?? {});
}

test("the_observe_description_says_what_a_condition_takes_and_where_the_row_limit_goes", () => {
  const observe = observeTool();
  // THE POPULATION IS THE SCHEMA: a key the condition declares and the description never names is a key the model
  // cannot discover, which is the property `tool-parameter-described.test.ts` holds for the top level. The assertion
  // COLLECTS the missing names rather than stopping at the first one, so a failure says every key the description forgot.
  const unnamedKeys = conditionKeys(observe).filter((key) => !observe.description.includes(`\`${key}\``));
  assert.deepEqual(unnamedKeys, [], `the description must name every key a condition declares: ${observe.description}`);
  // THE SENTENCE THAT WOULD HAVE PREVENTED THE GUESS: one sentence has to put the row cap OUTSIDE the condition, in
  // the same breath as `select`, because that is the shape of the mistake - `limit` written as a condition key.
  const sentences = observe.description.split(/(?<=[.。])\s*/u);
  const statesSiblings = sentences.filter(
    (sentence) => sentence.includes("`limit`") && sentence.includes("`select`") && /condition/iu.test(sentence),
  );
  assert.notDeepEqual(
    statesSiblings,
    [],
    `a sentence must say that \`limit\` sits beside \`select\` and not inside a condition: ${observe.description}`,
  );
  assert.deepEqual(
    statesSiblings.length > 1 ? statesSiblings.slice(1) : [],
    [],
    "one sentence says it; a second one saying it differently would be a second spelling of the same rule",
  );
});

test("her_call_reaches_the_reader_that_names_the_fix_instead_of_the_sdk_that_refuses_blankly", async () => {
  const observe = observeTool();
  // WHAT Pi DOES WITH THE SCHEMA. Its agent loop validates a call with TypeBox over the tool's own `parameters`
  // (`Convert`, then `Compile(parameters).Check`) and never runs `execute`, so a schema that refuses this call is the
  // refusal the model gets - measured above, verbatim. These are those two steps over this same schema object.
  const args = structuredClone(HER_CALL) as Record<string, unknown>;
  Convert(observe.parameters, args);
  const errors = Compile(observe.parameters).Errors(args);
  assert.deepEqual(
    errors.map((error) => `${String(error.instancePath)}: ${String(error.message)}`),
    [],
    "the SDK's validator must admit a call this tool has a sentence for",
  );
  // AND THE SENTENCE IS OURS: the reader refuses the key by name and says where the row cap is written.
  const result = await observe.execute("t", args, new AbortController().signal, () => {}, {});
  const text = result.content[0]?.text ?? "";
  assert.equal(
    (result.details as { reasonCode?: string }).reasonCode,
    "observation_selection_unknown_key:select.limit",
  );
  assert.match(text, /一个条件只认/u, `the refusal names what a condition does take: ${text}`);
  assert.match(text, /`limit`[^。]*`select`/u, `and where \`limit\` is written instead: ${text}`);
});

test("a point set written inside a condition is told where it belongs, by name", async () => {
  const observe = observeTool();
  // THE SECOND SHAPE OF THE SAME MISTAKE: coordinates written into a condition instead of the top-level `tiles`
  // argument. It is a plausible guess - a condition already takes `x` and `y` - and the answer has to say where a point
  // set lives, not only that the word is unknown.
  const args = structuredClone({
    select: [{ tiles: [[50, 20]], x: { from: 50, to: 51 }, y: { from: 20, to: 21 } }],
  }) as Record<string, unknown>;
  Convert(observe.parameters, args);
  const errors = Compile(observe.parameters).Errors(args);
  assert.deepEqual(
    errors.map((error) => `${String(error.instancePath)}: ${String(error.message)}`),
    [],
    "the SDK's validator must admit the call, so the reader below is the one that answers",
  );
  const result = await observe.execute("t", args, new AbortController().signal, () => {}, {});
  const text = result.content[0]?.text ?? "";
  assert.equal(
    (result.details as { reasonCode?: string }).reasonCode,
    "observation_selection_unknown_key:select.tiles",
  );
  assert.match(text, /顶层参数/u, `the refusal says which level a point set belongs to: ${text}`);
  assert.match(text, /`tiles`/u, `and names the argument: ${text}`);
});

test("a stride written as a condition key is told which range it belongs inside", async () => {
  // MEASURED `multiplayer-loop-31b68cae`: `select: [{ step: 2, x: {...}, y: {...} }]` - every piece legal except the level,
  // and `step` is a RANGE member (`{ from, to, step }`), not a condition key.
  const observe = observeTool();
  const args = structuredClone({
    select: [{ step: 2, x: { from: 50, to: 54 }, y: { from: 20, to: 24 } }],
  }) as Record<string, unknown>;
  Convert(observe.parameters, args);
  assert.deepEqual(Compile(observe.parameters).Errors(args), [], "the validator admits it so this reader answers");
  const result = await observe.execute("t", args, new AbortController().signal, () => {}, {});
  const text = result.content[0]?.text ?? "";
  assert.equal(
    (result.details as { reasonCode?: string }).reasonCode,
    "observation_selection_unknown_key:select.step",
  );
  assert.match(text, /from, to, step/u, `the refusal says where the stride goes: ${text}`);
});
