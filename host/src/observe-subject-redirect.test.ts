// red-proof: history `multiplayer-loop-cf5a22e4` called `stardew_observe({subject:"inventory"})` on its fifth turn, was
// refused by the schema (this tool has no `subject`), and spent another turn guessing at `stardew_look_up`. The sentence
// below is the correction; the test proves it names a tool that actually exists rather than a name someone typed here.
import assert from "node:assert/strict";
import test from "node:test";

import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";

/** The tool names the observation factory publishes, read from the factory rather than written down. */
function observationToolNames(): Map<string, string> {
  const tools = createStardewObservationTools({} as never, undefined, undefined);
  const named = new Map<string, string>();
  for (const tool of tools as unknown as readonly { name: string; description?: string }[])
    named.set(tool.name, tool.description ?? "");
  return named;
}

test("the_observe_tool_says_where_a_subject_is_read_and_the_name_it_says_exists", () => {
  const names = observationToolNames();
  const observe = names.get("stardew_observe");
  assert.ok(observe !== undefined, "stardew_observe is published by this factory");
  assert.match(observe, /takes no `subject`/u, "it names the argument a model reaches for and does not have");
  assert.match(observe, /`stardew_look_up`/u, "and the tool that reads it");
  // THE NAME IS NOT TRUSTED: a sentence pointing at a tool nobody publishes is a second false friend.
  assert.ok(names.has("stardew_look_up"), "the tool the sentence names is one this surface really publishes");
});
