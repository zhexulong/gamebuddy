import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CompanionEventPump, FACT_PRODUCER, MAX_BATCH_BYTES, type WorldFact } from "./event-pump.js";
import { assertReportsWithoutInstructing } from "./fact-block-prose.test-support.js";
import {
  ADDRESSABLE_FACTS_HEAD,
  ADDRESSABLE_ROWS_HEAD,
  composeFactBrief,
  composeTurnRecallContext,
  composeWorldState,
  FACT_BRIEF_BLOCKS,
  provedGoneTargets,
  SCENE_CUE_HEAD,
  unchangedWorldAnswer,
  WORLD_STATE_STALE_TURNS,
  worldStateStaleCode,
} from "./fact-brief.js";
import { buildGameCompanionSystemPrompt } from "./game-surface-prompt-floor.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import {
  MAX_TARGET_FAMILIES_SHOWN,
  NON_ROW_FAMILIES,
  nearbyTargetFamilies,
  TARGET_FAMILY_LABELS,
} from "./game-world-vocabulary.js";
import { DEFAULT_IDENTITY_PROFILE } from "./identity-profile.js";
import {
  DECISION_FIELD_RANK,
  derivedEvidenceCeiling,
  MAX_WORLD_FACT_LINES,
  MODEL_FIELD_CEILINGS,
  type ModelVisibleField,
} from "./model-field-budget.js";
import {
  EXECUTION_REQUEST_ARGUMENT_RULES,
  SNAPSHOT_KEYS,
  type Snapshot,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * THE FOUR BLOCKS, AS GATES RATHER THAN AS SHAPES SOMEONE REMEMBERED.
 *
 * <p>
 * The model's user message was one stringified object for a year: measured 2026-11-10 (`round44`, 109 delivered
 * batches) it averaged 11,066 characters, carried `worldFacts` and the SAME facts again under `events`, and the
 * player's own note ("找片水，钓条鱼回来") was one array element inside it - 0 of 162 thinking parts mentioned fishing.
 * `fact-brief.ts` replaces it with speech at the head of the message and four named blocks of prose after it.
 * </p>
 *
 * <p>
 * A prose format is easy to break silently: a block that is not in the closed set, a fact that leaks into the note, a
 * stray JSON envelope in the middle of the text. Each is one assertion below, and each names the member that broke.
 * </p>
 */

const world: Snapshot = {
  revision: 1205,
  location: "Farm",
  discoveryRadius: 6,
  tile: { x: 64, y: 15 },
  stamina: 82,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 3,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 620,
  dayOfMonth: 3,
  seasonIndex: 0,
  year: 1,
  weather: "rain",
  currentTool: "(T)Hoe",
  currentToolSlot: 0,
  toolSlots: [{ slot: 0, label: "(T)Hoe", category: "hoe", upgradeLevel: 2 }],
  inventoryItemFacts: [
    { slot: 0, qualifiedItemId: "(O)388", displayName: "木头", stack: 47 },
    { slot: 1, qualifiedItemId: "(O)390", displayName: "石头", stack: 12 },
  ],
  cropTargets: [
    { targetId: "crop_1", x: 62, y: 14, cropId: "24", displayName: "Cauliflower" },
    { targetId: "crop_2", x: 63, y: 14, cropId: "24", displayName: "Cauliflower" },
  ],
  // A real farm's families are big: the whole point of naming six tiles and counting the rest is that these rows
  // arrive at 20-64 each.
  weedTargets: Array.from({ length: 20 }, (_, index) => ({ targetId: `weed_${String(index)}`, x: 60 + index, y: 15 })),
  debrisTargets: Array.from({ length: 30 }, (_, index) => ({
    targetId: `debris_${String(index)}`,
    x: 64 + (index % 8),
    y: 11 + Math.floor(index / 8),
  })),
  rockSourceTargets: Array.from({ length: 12 }, (_, index) => ({
    targetId: `rock_${String(index)}`,
    x: 70 + index,
    y: 20,
  })),
  // A family the Mod published as EMPTY, so the block's `这一带没有：…` line has something to report. It used to be
  // `harvestTargets: []`, which is the family the crop merge retired.
  seedTargets: [],
} as unknown as Snapshot;

function fact(overrides: Partial<WorldFact> & Pick<WorldFact, "kind">): WorldFact {
  return Object.freeze({
    source: "stardew_mod",
    correlationId: overrides.kind,
    revision: 1,
    payload: {},
    ...overrides,
  }) as WorldFact;
}

const snapshotFact = (revision: number, payload: Snapshot = { ...world, revision } as Snapshot): WorldFact =>
  fact({ kind: "snapshot", eventId: `snapshot_${String(revision)}`, revision, payload: payload as never });

/** One batch that exercises every block: the player speaking, a fresh reading, events, and a settled programme. */
function richBatchFacts(): WorldFact[] {
  return [
    fact({ kind: "world_fact", eventId: "day_3", semanticKind: "day_started", payload: { day: 3 }, gameTime: "600" }),
    fact({
      kind: "world_fact",
      eventId: "dialogue_marnie",
      semanticKind: "npc_dialogue_presented",
      payload: { speaker: "Marnie", pages: ["早呀。"], choices: [] },
      gameTime: "620",
    }),
    fact({
      kind: "execution_receipt",
      eventId: "receipt_water_1",
      executionId: "exec_water",
      payload: {
        actionId: "water_crop",
        state: "rejected",
        reasonCode: "not_adjacent",
        evidence: { detail: "够不到 (74,22)，那块地不可耕" },
      },
      gameTime: "630",
    }),
    ...[2, 3, 4, 5].map((index) =>
      fact({
        kind: "execution_receipt",
        eventId: `receipt_route_${String(index)}`,
        executionId: `exec_route_${String(index)}`,
        payload: { actionId: "navigate_to_destination", state: "succeeded", reasonCode: "arrived" },
        gameTime: "630",
      }),
    ),
    fact({
      kind: "world_fact",
      eventId: "program_settled_plan_1",
      semanticKind: "program_settled",
      payload: {
        total: 2,
        counts: { succeeded: 1 },
        nodes: [{ actionId: "water_crop", state: "failed", reasonCode: "not_adjacent", hint: "先走近一点" }],
      },
    }),
  ];
}

const playerInput = {
  source: "player_text" as const,
  inputId: "input_1",
  text: "找片水，钓条鱼回来",
  locale: "zh-CN",
  timestampMs: 1,
};

function richBrief(): string {
  return composeFactBrief({
    inputs: [playerInput],
    snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: richBatchFacts(),
    locale: "zh-CN",
  });
}

/** Every block name the text opens, in order. */
function blocksOf(text: string): string[] {
  return [...text.matchAll(/<([a-z-]+)>/gu)].map((match) => match[1] ?? "");
}

test("block_coverage: every block the composer emits is in the closed set, and every member is emitted", () => {
  // The population is `FACT_BRIEF_BLOCKS` - the declaration the prompt floor names - so a fifth block cannot be
  // emitted without failing here by name, and a member that no composition ever produces is dead weight in the floor.
  const emitted = new Set(blocksOf(richBrief()));
  const outside = [...emitted].filter((name) => !(FACT_BRIEF_BLOCKS as readonly string[]).includes(name));
  assert.deepEqual(outside, [], `these blocks are not in FACT_BRIEF_BLOCKS: ${outside.join(", ")}`);
  const unproduced = FACT_BRIEF_BLOCKS.filter((name) => !emitted.has(name));
  assert.deepEqual(
    unproduced,
    [],
    `the fixture produces no <${unproduced.join("> or <")}> block, so nothing here proves the composer can emit it`,
  );
  // The same text also proves each block is CLOSED: an opening tag with no closing tag of the same name would leave
  // the model with a block whose end it cannot see.
  const text = richBrief();
  for (const name of FACT_BRIEF_BLOCKS) {
    assert.equal(
      text.split(`<${name}>`).length,
      text.split(`</${name}>`).length,
      `the <${name}> block is opened and closed a different number of times`,
    );
  }
});

/**
 * The prompt floor's block sentence, as ONE place the count can come from.
 *
 * <p>
 * The floor (`game-surface-prompt-floor.ts` `fact_batch_blocks`) introduces the delivery in prose - "Every turn's message
 * is the machine's report, in 4 blocks - &lt;world-state&gt; … &lt;execution-result&gt;" - and that `4` is READ FROM
 * `FACT_BRIEF_BLOCKS.length` rather than typed, which is the property this test holds. It was typed once: `<in-flight>`
 * made the set five on 2026-11-11 while the paragraph still said four, and `identity-profile.ts` and
 * `game-surface-prompt-floor.test-support.ts` carried another lane's uncommitted hunk for that paragraph at the time.
 * </p>
 *
 * <p>
 * WHAT WAS WRONG WITH THE FIRST FIX, and why this one refuses to skip. It matched the sentence's PHRASING - `prose in
 * (\d|[a-z]+) blocks` - and when the rule was rewritten (2026-11-23, "follows as prose in four blocks" became "the
 * machine's report, in 4 blocks") the pattern stopped matching anything. The guard then called `context.skip` with
 * `floor_says_-1_blocks`, which is the one node:test verdict that says "not run" rather than "passed": a green line in
 * the summary, and the count unexamined on every run since. A guard that skips when it cannot read its population is not
 * a guard. So the population is now the CLOSED SET - the sentence that names every block `FACT_BRIEF_BLOCKS` declares,
 * whatever its wording - and both ways of losing it are red: no such sentence (`floor_block_sentence_absent`), and a
 * sentence whose number is not the set's length (`floor_block_count_owes_update`).
 * </p>
 */
/**
 * THE LOBBY'S WORDS REACH HER PROMPT, which is what the whole `multiplayer_chat` fact exists for.
 *
 * <p>
 * MEASURED BY CONSTRUCTION BEFORE THIS UNIT: the Mod publishes the fact
 * (`Sensory/MultiplayerChatReception.cs`), and `fact-brief.ts` had no case for its kind - so a line another player spoke
 * arrived, matched no branch of `worldFactLine`, and was printed as the literal token `multiplayer_chat` under
 * `<world-facts>`. A co-op promise ("东边那棵树先别动") therefore never entered her input, and every judgement that needed
 * her to have heard it was measuring a prompt that could not carry it.
 * </p>
 *
 * <p>
 * THE LINE IS ASSERTED WHERE IT LANDS AND FOR WHAT IT SAYS: the block it belongs to is `<world-facts>` - the one that
 * carries what she has to decide on, beside `npc_dialogue_presented` - and the sentence names the speaker, the words
 * verbatim, the clock the fact arrived at, and the day that qualifies that clock.
 * </p>
 */
test("a_multiplayer_chat_fact_reaches_her_prompt_naming_the_speaker_the_words_and_the_clock", () => {
  const chat = (payload: Record<string, unknown>) =>
    fact({
      kind: "world_fact",
      eventId: "multiplayer_chat_1",
      semanticKind: "multiplayer_chat",
      payload,
      gameTime: "2210",
      revision: 1205,
    });
  const render = (payload: Record<string, unknown>): string =>
    composeFactBrief({
      inputs: [],
      snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
      events: [chat(payload)],
      locale: "zh-CN",
    });

  const lobby = render({
    speaker: "Mika",
    text: "东边那棵树先别动，等我回来一起看。",
    textTruncated: false,
    addressedToThisPlayer: false,
    day: 34,
  });
  const line = lobby.split("\n").find((text) => text.includes("东边那棵树先别动")) ?? "";
  assert.notEqual(line, "", `the words never reached the prompt:\n${lobby}`);
  assert.match(line, /^- 22:10 第 34 天 玩家「Mika」说：「东边那棵树先别动，等我回来一起看。」/u);
  assert.ok(
    lobby.indexOf("<world-facts>") < lobby.indexOf(line) && lobby.indexOf(line) < lobby.indexOf("</world-facts>"),
    `the chat line is not in <world-facts>, the block of what she has to decide on:\n${lobby}`,
  );
  assert.equal(lobby.includes("multiplayer_chat"), false, `the bare kind is not a sentence she can read:\n${lobby}`);

  // A line said TO her says so; a line past the wire's bound says it was cut; an unattributable speaker is a person whose
  // name nobody measured, never the machine's `not_measured` printed as if it were a name.
  const toHer = render({
    speaker: "Mika",
    text: "过来看看",
    textTruncated: true,
    addressedToThisPlayer: true,
    day: 34,
  });
  assert.match(toHer, /玩家「Mika」只对你说：「过来看看」（原话更长，这里只有前面一段）/u);
  const unnamed = render({
    speaker: "not_measured",
    text: "有人吗",
    textTruncated: false,
    addressedToThisPlayer: false,
    day: 34,
  });
  assert.match(unnamed, /有人说：「有人吗」/u);
  assert.equal(unnamed.includes("not_measured"), false, `an absent name is not a token in her sentence:\n${unnamed}`);
});

/**
 * A FIELD THE HOST DOES NOT KNOW IS NAMED, NOT SWALLOWED.
 *
 * <p>
 * The payload is read field by field, so a field the Mod adds later would disappear without a word: the line would still
 * read as a whole account of what someone said. The declaration the line reads (`MULTIPLAYER_CHAT_FIELDS`) is what makes
 * that visible - the words she heard are still spoken, and the disagreement between the two sides of the wire is stated
 * on the block's ADDRESS line, where this file keeps every machine spelling it does not put in a sentence.
 * </p>
 *
 * <p>
 * AND IT MUST NOT FIRE ON A PAYLOAD THE HOST KNOWS WHOLE: the control is the same fact without the extra field, whose
 * delivery must carry no address line at all.
 * </p>
 */
test("an_unknown_multiplayer_chat_field_is_refused_by_name_rather_than_silently_dropped", () => {
  const chat = (payload: Record<string, unknown>): WorldFact =>
    fact({
      kind: "world_fact",
      eventId: "multiplayer_chat_2",
      semanticKind: "multiplayer_chat",
      payload,
      gameTime: "2210",
      revision: 1205,
    });
  const render = (events: readonly WorldFact[]): string =>
    composeFactBrief({
      inputs: [],
      snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
      events,
      locale: "zh-CN",
    });
  const known = { speaker: "Mika", text: "晚安", textTruncated: false, addressedToThisPlayer: false, day: 34 };

  const drifted = render([chat({ ...known, channel: "lobby" })]);
  assert.ok(
    drifted.includes(`unknown_field=channel`),
    `the field the Host cannot read is named on the address line:\n${drifted}`,
  );
  // The words still reach her: a contract drift may cost the extra field, never the sentence somebody spoke.
  assert.match(drifted, /玩家「Mika」说：「晚安」/u);
  assert.equal(
    drifted.split("\n").filter((line) => line.includes("channel") && !line.startsWith(ADDRESSABLE_FACTS_HEAD)).length,
    0,
    `the machine spelling belongs on the address line, not in the sentence:\n${drifted}`,
  );

  const whole = render([chat(known)]);
  assert.equal(
    whole.includes(ADDRESSABLE_FACTS_HEAD),
    false,
    `a payload the Host knows whole owes no address at all:\n${whole}`,
  );
});

test("floor_block_count: the prompt floor states the closed set's own length, and names each member", () => {
  const floor = buildGameCompanionSystemPrompt(DEFAULT_IDENTITY_PROFILE);
  const sentences = floor.split(/(?<=[.!?。！？])\s+/u).filter((piece) => piece.trim() !== "");
  const carriers = sentences.filter((sentence) => FACT_BRIEF_BLOCKS.every((name) => sentence.includes(`<${name}>`)));
  assert.equal(
    carriers.length,
    1,
    `floor_block_sentence_absent: ${String(carriers.length)} sentence(s) of the Game prompt name all ` +
      `${String(FACT_BRIEF_BLOCKS.length)} blocks of FACT_BRIEF_BLOCKS, so the count this gate is about is stated nowhere ` +
      "and a green verdict would be a statement about nothing",
  );
  const sentence = carriers[0] ?? "";
  const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  const token = /(\d+|[a-z]+)\s+blocks?\b/u.exec(sentence)?.[1] ?? "";
  const stated = /^\d+$/u.test(token) ? Number.parseInt(token, 10) : NUMBER_WORDS.indexOf(token);
  assert.notEqual(
    stated,
    -1,
    `floor_block_count_absent: this sentence names every block and states no count at all: ${JSON.stringify(sentence)}`,
  );
  assert.equal(
    stated,
    FACT_BRIEF_BLOCKS.length,
    `floor_block_count_owes_update:game-surface-prompt-floor.ts:fact_batch_blocks:floor_says_${String(stated)}_blocks;FACT_BRIEF_BLOCKS_is_${String(FACT_BRIEF_BLOCKS.length)}`,
  );
  const named = [...new Set([...sentence.matchAll(/<([a-z-]+)>/gu)].map((match) => match[1] ?? ""))].sort();
  assert.deepEqual(
    named,
    [...FACT_BRIEF_BLOCKS].sort(),
    "the floor names the blocks the delivery carries, and no block it does not",
  );
  process.stdout.write(`floor_blocks examined ${String(stated)} of FACT_BRIEF_BLOCKS\n`);
});

test("player_speech_head: the player's words are the head of the message, untouched, and outside every block", () => {
  const text = richBrief();
  assert.equal(
    text.split(playerInput.text).length - 1,
    1,
    `player_speech_not_verbatim: the player's words appear ${String(text.split(playerInput.text).length - 1)} time(s) in\n${text}`,
  );
  // THE HEAD, not merely present: a block that opened the message would put the machine first and the person second,
  // and `player_speech_inside_a_fact_block` is the whole defect this shape replaced.
  const firstBlockAt = text.indexOf("<");
  assert.notEqual(firstBlockAt, -1, `the message carries no blocks at all:\n${text}`);
  assert.ok(
    text.startsWith(playerInput.text),
    `player_speech_inside_a_fact_block: the message opens ${JSON.stringify(text.slice(0, 40))} rather than with the words the person typed`,
  );
  const head = text.slice(0, firstBlockAt);
  assert.ok(
    head.includes(playerInput.text),
    `player_speech_inside_a_fact_block: the words sit inside a block; the head of the message is ${JSON.stringify(head)}`,
  );
  // A label or wrapper is the third way speech stops being speech: the words are present, the block is absent, and the
  // person is still reading as a field of the machine's report.
  for (const wrapper of ["player-note", "他跟你说的", "给你做的", "不是给你做的", "上面没有给你做的事"])
    assert.equal(
      text.includes(wrapper),
      false,
      `player_speech_labelled: ${JSON.stringify(wrapper)} appears in the delivery, so the speech is a labelled section`,
    );
});

test("bare_json_in_model_text: the composed text is prose, not an envelope", () => {
  const text = richBrief();
  // The shape this replaces carried `{"kind":"gamebuddy_fact_batch"` and `":"` between every key and value. Either
  // marker in a block means a JSON object has leaked into the model's message.
  assert.equal(text.includes('{"'), false, `the composed text contains a JSON object: ${text.slice(0, 200)}`);
  assert.equal(text.includes('":"'), false, `the composed text contains a JSON key/value pair: ${text.slice(0, 200)}`);
  assert.equal(text.includes("gamebuddy_fact_batch"), false, "the delivery no longer announces a wire kind at all");
});

test("the world block names its revision and its freshness, and never claims to be the world", () => {
  const fresh = composeWorldState({ snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.match(fresh, /^<world-state>\n世界（revision 1205，刚刚更新）$/mu);
  const stale = composeWorldState({ snapshot: world, revision: 1205, ageTurns: 3, ageMs: 0, contentAgeMs: 90_000 });
  assert.match(stale, /^<world-state>\n世界（revision 1205，本轮无新观察）$/mu);
  assert.match(stale, /（这是 3 轮之前看到的，世界已经不一样了）/u, "and how old the reading is, in words");
  const nothing = composeWorldState(undefined);
  assert.equal(nothing, "<world-state>\n世界：尚未收到观察\n</world-state>");
});

test("the stale note states how old the reading is, and states no order beside it", () => {
  // Past the declared bound the age becomes the token itself, and the sentence inside it shipped a second clause —
  // `；先看一眼再动手`. That clause is an order, which the census's `fact_block_issues_an_instruction` owns and a fact
  // block has no authority to give: the note reports the age and what the age means, and stops there.
  const stale = { ageTurns: WORLD_STATE_STALE_TURNS, revision: 1205, ageMs: 1_000, contentAgeMs: 900_000 };
  // THE TOKEN CARRIES THE CONTENT'S AGE, and the reading's own age travels beside it: a picture re-read a second ago is as
  // invalid as it was before the re-read, and a token keyed on the re-read would have said "one second old" here.
  assert.equal(
    worldStateStaleCode(stale),
    `world_state_stale:${String(WORLD_STATE_STALE_TURNS)};1205;900000`,
    "the stale token must state how old the PICTURE is, not how long ago it was re-read",
  );
  const text = composeWorldState({ snapshot: world, ...stale });
  // The note is the token and the parenthetical that says what it means, wherever the block puts them.
  const at = text.indexOf(worldStateStaleCode(stale));
  assert.ok(
    at >= 0,
    `${String(WORLD_STATE_STALE_TURNS)} turns of silence is past the declared bound, so the age is the token: ${text}`,
  );
  const close = text.indexOf("）", at);
  const note = text.slice(at, close < 0 ? text.length : close + 1);
  assert.match(
    note,
    new RegExp(`${String(stale.ageTurns)} 轮之前`, "u"),
    `the sentence says the age in words: ${note}`,
  );
  assert.match(note, /世界已经不是这样了/u, `and what that age means for the reading: ${note}`);
  assertReportsWithoutInstructing(note, "the world-state stale note");
});

test("the scene holding the body says whether its content was published at all", () => {
  // MEASURED (a live run, day 1 12:30): the vanilla Community Center event fired (`event_up=true`,
  // `Warping to CommunityCenter`), `express_emote` was refused `cutscene_active`, and the block she read said only
  // `身体: 忙 · 持有: event`. Nothing named the scene, so she invented its content - "about Lewis dragging me to that
  // broken center, and I heard him say he'd sell it to JOJA" - and `companion_interaction_gate` refused that line as
  // `unobserved_event`. A hold word that names no content is an invitation to write it.
  const held = { ...world, actionable: false, actorDispositionKind: "event" } as Snapshot;
  const reading = { snapshot: held, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 };

  // NOTHING PUBLISHED: the block says so, in the words the guard below reads. `未发布` is about the delivery, not about
  // the world - the alternative is the model filling the silence with a scene the Mod never read.
  const silent = composeFactBrief({ inputs: [], snapshot: reading, events: [], locale: "zh-CN" });
  const note = /^过场: [^\n]*$/mu.exec(silent)?.[0] ?? "";
  assert.match(note, /^过场: 内容未发布/u, `the scene is named, and its content as unpublished: ${silent}`);
  assertReportsWithoutInstructing(note, "the scene-content note");

  // PUBLISHED: the same fixture with the box's own words carries them, and the block does not deny them. The words are
  // the Mod's (`modal_presented.text` is `DialogueBox.getCurrentString()` at the mount; `npc_dialogue_presented.pages`
  // is the transcript), so the state block must not restate them - it only stops claiming they are missing.
  const spoken = composeFactBrief({
    inputs: [],
    snapshot: reading,
    events: [
      fact({
        kind: "world_fact",
        eventId: "dialogue_lewis",
        semanticKind: "npc_dialogue_presented",
        payload: { speaker: "Lewis", pages: ["这里曾经是这个镇子的骄傲。"], choices: [] },
      }),
    ],
    locale: "zh-CN",
  });
  assert.ok(spoken.includes("这里曾经是这个镇子的骄傲。"), `the published line reaches her: ${spoken}`);
  assert.equal(
    spoken.includes("内容未发布"),
    false,
    `a delivery that published the words must not also say they are unpublished: ${spoken}`,
  );

  // AND A FREE BODY SAYS NOTHING ABOUT A SCENE: the note is the hold's, not every block's.
  const free = composeWorldState({ snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.equal(free.includes("内容未发布"), false, `no hold, no scene note: ${free}`);

  // AND A BLOCK THAT IS NOT A DELIVERY MAKES NO CLAIM: `stardew_observe`'s answer is composed from a snapshot alone, so
  // it has no delivery to speak about and must not deny the words the turn's own message quoted.
  const observed = composeWorldState({ snapshot: held, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.equal(
    observed.includes("内容未发布"),
    false,
    `a snapshot-only block claims nothing about what was published: ${observed}`,
  );
});

test("the world block names the objects she acts on, with their tiles", () => {
  const text = composeWorldState({ snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.match(text, /手持: 锄头/u, "the held tool is said in words");
  assert.match(text, /作物 Cauliflower \(63,14\)/u, "the nearest dry crop is named with its tile, nearest first");
  assert.match(text, /杂草 \(64,15\)/u, "the nearest weed tile is named");
  assert.match(text, /这一带没有/u, "and a family the Mod published as empty says so");
});

test("own_health_in_the_world_block: her hit points are in the text she reads, bare and never completed", () => {
  const block = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });

  // The fact, in the shape the stamina beside it uses. Before this line `health` was exempted by a rendering into
  // `contextProjection.hud`, a block nothing in the tree reads (`host/src/host-service.ts:1235` is its only consumer).
  const hurt = block({ ...world, health: 45 } as Snapshot);
  assert.match(hurt, /血量: 45/u, `her own health is in the block she reads: ${hurt}`);

  // BARE when the wire publishes no maximum: a `45/100` would be a number this file invented, the same rule
  // `formatGameStamina` follows for stamina.
  assert.equal(/血量: 45\//u.test(hurt), false, `no invented maximum beside the reading: ${hurt}`);

  // ABSENT IS NOT A HEALTHY DEFAULT: a reading that is not a finite number prints nothing at all.
  for (const unreadable of [Number.NaN, Number.POSITIVE_INFINITY, undefined])
    assert.equal(
      /血量/u.test(block({ ...world, health: unreadable } as unknown as Snapshot)),
      false,
      `an unreadable health reading (${String(unreadable)}) is silence, not a full bar`,
    );
});

test("own_health_in_the_world_block: a published maximum shows health/maxHealth without inventing one", () => {
  const block = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });

  const hurt = block({ ...world, health: 45, maxHealth: 120 } as Snapshot);
  assert.match(hurt, /血量: 45\/120/u, `published health maximum is rendered: ${hurt}`);
  assert.equal(/maxHealth/u.test(hurt), false, `the wire identifier never reaches the text: ${hurt}`);

  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
    const bare = block({ ...world, health: 45, maxHealth: invalid } as Snapshot);
    assert.match(bare, /血量: 45(?:；|$)/u, `invalid maximum ${String(invalid)} keeps the bare reading: ${bare}`);
    assert.equal(/血量: 45\//u.test(bare), false, `invalid maximum ${String(invalid)} never invents /100: ${bare}`);
  }
});

test("can_water_beside_the_held_tool: the can's own water reaches the prose, and an absent reading says nothing", () => {
  const block = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  const can = {
    slot: 2,
    qualifiedItemId: "(T)WateringCan",
    label: "(T)WateringCan",
    displayName: "喷壶",
    water: 40,
    max: 40,
  };
  const heldCan = { slot: 2, label: "(T)WateringCan", category: "watering_can" };

  // THE RUN'S OWN SHAPE (2026-11-11, the 08:50 batch): the axe in hand, one can in the pack at slot 2, and the wire
  // publishing `water 40, max 40` in a family the block never read.
  const carried = block({ ...world, wateringCanFacts: [can] } as unknown as Snapshot);
  assert.match(carried, /壶里的水: 剩40\/40/u, `the published water figure is in the block she reads: ${carried}`);
  assert.match(carried, /身上带着/u, "and it is added beside the pack list rather than replacing it");

  // Beside the HELD tool: the figure follows the hand that is in the can, in the same reading order.
  const holding = block({
    ...world,
    currentTool: "(T)WateringCan",
    currentToolSlot: 2,
    toolSlots: [...(world.toolSlots ?? []), heldCan],
    wateringCanFacts: [can],
  } as unknown as Snapshot);
  assert.match(holding, /手持: 洒水壶/u, "the held tool is still named in words");
  assert.ok(
    holding.indexOf("手持: 洒水壶") < holding.indexOf("壶里的水: 剩40/40"),
    `the water figure follows the held tool: ${holding}`,
  );

  // A can the Mod measured as EMPTY is a fact and prints as one: zero is the number a gauge reports, so it must be
  // distinguishable from silence.
  assert.match(
    block({ ...world, wateringCanFacts: [{ ...can, water: 0 }] } as unknown as Snapshot),
    /壶里的水: 剩0\/40/u,
    "a measured empty can says so",
  );

  // ABSENT IS NOT ZERO: the family is gated on `refill_watering_can` being advertised, so a Mod that did not publish it
  // must not read as an empty can.
  const absent = block(world);
  assert.equal(/壶里的水/u.test(absent), false, `an absent family prints nothing: ${absent}`);
  assert.equal(/0\/0/u.test(absent), false, "and nothing invents a level for it");

  // Two cans and neither in her hand is not a question one figure answers, so it answers none.
  const ambiguous = block({
    ...world,
    wateringCanFacts: [can, { ...can, slot: 3 }],
  } as unknown as Snapshot);
  assert.equal(/壶里的水/u.test(ambiguous), false, `two unheld cans print no figure: ${ambiguous}`);
});

test("pack_rows_are_addressable_and_the_sentence_stays_a_sentence", () => {
  // THE POPULATION IS TWO AUTHORITIES CROSSED, never today's line. The row's fields are the wire document's own
  // (`$defs.inventoryItemFact.properties`) and the names an action DEMANDS are the Host validator's own
  // (`EXECUTION_REQUEST_ARGUMENT_RULES`, whose `exactArgs` rows carry `argumentNames` as data). `expected<Field>` counts
  // as naming `<Field>`, because that is the pair `open_geode` refuses a stale copy of.
  const demanded = arguedInventoryRowFields();
  assert.ok(
    demanded.length > 0,
    "the schema's row fields and the validator's argument names crossed to nothing, so this test would assert nothing",
  );

  /** The one sentence of `<world-state>` that answers "what is in my pack". */
  const packSentence = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 })
      .split("\n")
      .flatMap((line) => line.split("；"))
      .find((part) => part.includes("身上带着")) ?? "";

  /** The one field of the block that carries an address rather than a sentence. */
  const addressLine = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 })
      .split("\n")
      .find((line) => line.startsWith(ADDRESSABLE_ROWS_HEAD)) ?? "";

  const withSlot = (slot: number): Snapshot =>
    ({
      ...world,
      inventoryItemFacts: [{ slot, qualifiedItemId: "(O)378", displayName: "铜矿石", stack: 5 }],
    }) as unknown as Snapshot;

  // THE ROW'S OWN VALUES, one per demanded field, chosen so no one of them contains another: 23 is not inside
  // `(O)378`, `铜矿石` carries no digit, and the stack is a single digit the slot cannot hide behind.
  const SLOT = "23";
  const QUALIFIED_ITEM_ID = "(O)378";
  const DISPLAY_NAME = "铜矿石";
  const STACK = "5";
  const values: Readonly<Record<string, string>> = Object.freeze({
    slot: SLOT,
    qualifiedItemId: QUALIFIED_ITEM_ID,
    displayName: DISPLAY_NAME,
    stack: STACK,
  });
  const sentence = packSentence(withSlot(23));
  const address = addressLine(withSlot(23));
  // A FIELD AN ARGUMENT DEMANDS IS REACHABLE FROM THIS BLOCK. It is not required to be in the sentence: what makes it
  // reachable is that it is printed, in this block, this turn, spelled as the wire spells it.
  const block = `${sentence}${address === "" ? "" : `\n${address}`}`;
  const dropped = demanded.filter((field) => !block.includes(values[field] ?? "\u0000"));
  assert.deepEqual(
    dropped,
    [],
    `these row fields are demanded by an action argument and do not reach the block: ${dropped.join(", ")} | ${block}`,
  );

  // AND THE SENTENCE CARRIES NONE OF THEM. `5 份 防风草种子 (O)472 [槽 2]` reads as a machine's report: the qualified id
  // and the slot marker belong to the address field, and a line that welds them into its spine is the input a run learns
  // to answer with ids from.
  assert.equal(
    sentence.includes(QUALIFIED_ITEM_ID),
    false,
    `the qualified item id must not be in the sentence: ${sentence}`,
  );
  assert.equal(/\[槽/u.test(sentence), false, `and no slot marker either: ${sentence}`);
  assert.equal(
    new RegExp(`(?<!\\d)${SLOT}(?!\\d)`, "u").test(sentence),
    false,
    `and not the slot as a bare number: ${sentence}`,
  );
  assert.match(
    sentence,
    new RegExp(`${STACK} 份 ${DISPLAY_NAME}`, "u"),
    `the count and the name are the sentence: ${sentence}`,
  );

  // THE ADDRESS IS THE PAIR THE ARGUMENT TAKES.
  assert.match(address, /\(O\)378/u, `the address field carries the qualified id: ${address}`);
  assert.match(address, /(?<!\d)23(?!\d)/u, `and the slot: ${address}`);

  // A PRINTED CONSTANT IS NOT THE ROW'S SLOT. The same pack at another slot must read differently and must not still
  // say 23: a renderer that printed the first slot it ever saw, or a `0` default, passes the assertion above and fails
  // this one.
  const elsewhere = addressLine(withSlot(41));
  assert.notEqual(elsewhere, address, `two different slots render the same address: ${elsewhere}`);
  assert.equal(
    /(?<!\d)23(?!\d)/u.test(elsewhere),
    false,
    `the address field still names the slot it was not given: ${elsewhere}`,
  );
  assert.match(elsewhere, /(?<!\d)41(?!\d)/u, `and it names the one it was: ${elsewhere}`);

  // A TRUNCATED LIST STILL SAYS WHERE THE SLOTS ARE. The bound drops rows, and a dropped row cannot be addressed from
  // this block at all, so the sentence has to name the reading that carries the whole family.
  const crowded = packSentence({
    ...world,
    inventoryItemFacts: Array.from({ length: 12 }, (_, index) => ({
      slot: 30 + index,
      qualifiedItemId: `(O)${String(400 + index)}`,
      displayName: `矿石${String(index)}`,
      stack: 1,
    })),
  } as unknown as Snapshot);
  assert.match(crowded, /其余 4 种未列出/u, `the bound states what it left out: ${crowded}`);
  assert.doesNotMatch(
    crowded,
    /全都要看用 stardew_observe/u,
    `world-state should not inject tool coaching: ${crowded}`,
  );
});

test("a reading that has not changed is one line, not the whole world again", () => {
  const answer = unchangedWorldAnswer(1205);
  assert.equal(answer, "自 revision 1205 以来世界没有变化");
  const full = composeWorldState({ snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  // The reading is stated as the two lengths, so a future change that quietly returns the dump cannot pass by
  // looking like a sentence.
  assert.ok(
    answer.length < full.length / 4,
    `the unchanged answer is ${String(answer.length)} chars and the dump is ${String(full.length)} - it must be a line`,
  );
});

test("world_state_present: the pump states the world on EVERY batch, including batches that brought no snapshot", async () => {
  const pump = new CompanionEventPump();
  const batches: string[] = [];
  pump.enqueueFact(snapshotFact(1205), FACT_PRODUCER.adapterIngress);
  // A person's word opens a turn, which a settlement no longer does: a settlement with no surface is CARRIED into the next
  // turn (`no_surface_for: receipt:succeeded`), so a fixture built from settlements would measure the carry ledger rather
  // than the property under test. The property is the one this test names: every batch states the world.
  pump.enqueuePlayerInput({ source: "player_text", inputId: "input_1", text: "hello", locale: "en", timestampMs: 1 });
  await pump.flush({
    async deliver(batch) {
      batches.push(batch.text);
    },
  });
  // Three later turns, none of which observes anything: each is opened by the player and must still state the world.
  for (let index = 2; index <= 4; index += 1) {
    pump.enqueuePlayerInput({
      source: "player_text",
      inputId: `input_${String(index)}`,
      text: "hello",
      locale: "en",
      timestampMs: index,
    });
    await pump.flush({
      async deliver(batch) {
        batches.push(batch.text);
      },
    });
  }
  const carrying = batches.filter((text) => text.includes("<world-state>")).length;
  assert.equal(carrying, batches.length, `world_state_present ${String(carrying)}/${String(batches.length)}`);
  assert.equal(batches.length, 4, "and the run has four batches to count, so the ratio is not 0/0");
  assert.match(batches[1] ?? "", /本轮无新观察/u, "a batch with no observation says so");
  assert.match(batches[1] ?? "", /体力: 82/u, "and still states what the last observation saw");

  // THE READINGS, printed rather than estimated.
  process.stdout.write(`world_state_present ${String(carrying)}/${String(batches.length)}\n`);
});

test("prose_cost_per_batch: what one delivery costs, against the envelope it replaces", () => {
  const facts = richBatchFacts();
  const inputs = [playerInput];
  const prose = composeFactBrief({
    inputs,
    snapshot: { snapshot: world, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: facts,
    locale: "zh-CN",
  });
  // round44's own shape, computed from the SAME contents so the two numbers describe one batch: the envelope was
  // `{kind, batchId, disposition, triggerEventIds, playerInputs, worldFacts, events}`, with `events` a second copy of
  // the presentable facts and the whole snapshot under `payload`.
  const envelope = JSON.stringify({
    kind: "gamebuddy_fact_batch",
    batchId: "batch_fixture",
    disposition: "steer",
    triggerEventIds: inputs.map((input) => input.inputId),
    playerInputs: inputs,
    worldFacts: [snapshotFact(1205), ...facts],
    events: [snapshotFact(1205), ...facts.filter((entry) => entry.kind === "world_fact")],
  });
  process.stdout.write(
    `prose_cost_per_batch ${String(prose.length)} chars against the same batch as JSON ${String(envelope.length)} chars\n`,
  );
  assert.equal(
    prose.length < envelope.length,
    true,
    `the prose delivery is ${String(prose.length)} chars and the envelope it replaces is ${String(envelope.length)}`,
  );
});

/** The wire's own schema document: the row shapes the Mod publishes and the Host validates. */
const WIRE_SCHEMA_PATH = fileURLToPath(new URL("../../protocol/bridge-v1.schema.json", import.meta.url));

/** One array family's declaration, and the record its rows point at. */
type WireFamily = Readonly<{ type?: string; items?: Readonly<{ $ref?: string }> }>;
type WireRecord = Readonly<{ properties?: Readonly<Record<string, unknown>> }>;

/**
 * The families the wire publishes whose rows carry a tile: `x` and `y`, the two keys `nearbyTargetFamilies` prints.
 *
 * THE POPULATION IS THE PROTOCOL DOCUMENT'S ROW SHAPE, not a family's name. The gate this replaces - and the one that let
 * `soilTiles` stay invisible - filtered `SNAPSHOT_KEYS` on `/(?:Targets|Sites|Slots)$/`: 120 keys, 75 examined, and
 * `soilTiles` is the only family the wire spells `*Tiles`, so the whole target list of `till_soil` sat outside its vision
 * while it reported green. `x`/`y` is not a spelling, it is the shape this composer prints, and a family added tomorrow is
 * judged by the same property with no edit here.
 */
/** The `inventoryItemFact` row's field names, from the wire document: what a row the Mod publishes carries. */
function inventoryRowFields(): readonly string[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as Readonly<{
    $defs?: Readonly<Record<string, WireRecord>>;
  }>;
  const fields = schema.$defs?.inventoryItemFact?.properties;
  if (fields === undefined)
    throw new Error("the wire schema declares no `$defs.inventoryItemFact.properties`: this gate reads it by shape");
  return Object.keys(fields);
}

/**
 * The row fields some action argument DEMANDS: `slot` by its own name, `qualifiedItemId` through
 * `expectedQualifiedItemId`.
 */
function arguedInventoryRowFields(): readonly string[] {
  const argumentNames = new Set(
    Object.values(EXECUTION_REQUEST_ARGUMENT_RULES).flatMap((rows) =>
      rows.flatMap((row) => (row.argumentNames === undefined ? [] : [...row.argumentNames])),
    ),
  );
  return inventoryRowFields().filter(
    (field) =>
      argumentNames.has(field) || argumentNames.has(`expected${field.charAt(0).toUpperCase()}${field.slice(1)}`),
  );
}

function wireTileFamilies(): readonly string[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as Readonly<{
    $defs?: Readonly<Record<string, WireRecord>>;
  }>;
  const families = schema.$defs?.snapshot?.properties as Readonly<Record<string, WireFamily>> | undefined;
  // A gate that silently examined nothing agrees with itself, so an unreadable document is a throw, not an empty list.
  if (families === undefined)
    throw new Error("the wire schema declares no `$defs.snapshot.properties`: this gate reads it by shape");
  const tile: string[] = [];
  for (const [family, spec] of Object.entries(families)) {
    if (spec.type !== "array") continue;
    const reference = spec.items?.$ref;
    if (typeof reference !== "string") continue;
    const row = schema.$defs?.[reference.slice(reference.lastIndexOf("/") + 1)]?.properties;
    if (row === undefined) continue;
    if ("x" in row && "y" in row) tile.push(family);
  }
  return tile;
}

/**
 * The tile families whose rows carry a `kind` AND a `displayName`: the wire's own statement that the rows of one
 * family are not one thing, and its own word for what each of them is.
 *
 * THE POPULATION IS THE ROW SHAPE, for the same reason `wireTileFamilies` is: a family added tomorrow is judged by the
 * same property with no edit here, and a family whose rows lose their name leaves the population loudly rather than
 * quietly passing it.
 */
function wireNamedRowFamilies(): readonly string[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as Readonly<{
    $defs?: Readonly<Record<string, WireRecord>>;
  }>;
  const families = schema.$defs?.snapshot?.properties as Readonly<Record<string, WireFamily>> | undefined;
  if (families === undefined)
    throw new Error("the wire schema declares no `$defs.snapshot.properties`: this gate reads it by shape");
  const named: string[] = [];
  for (const [family, spec] of Object.entries(families)) {
    if (spec.type !== "array") continue;
    const reference = spec.items?.$ref;
    if (typeof reference !== "string") continue;
    const row = schema.$defs?.[reference.slice(reference.lastIndexOf("/") + 1)]?.properties;
    if (row === undefined) continue;
    if ("x" in row && "y" in row && "kind" in row && "displayName" in row && family !== "farmBuildingTargets")
      named.push(family);
  }
  return named;
}

/**
 * A row family whose rows carry a `kind` prints WHAT stands on the tile, not only where.
 *
 * WHY (measured 2026-11-14, `round57`). The Mod published the FarmHouse's furniture with its own names -
 * `{"displayName":"床","kind":"placed_furniture","x":9,"y":8}`, beside `橡木桌`, `橡木椅子`, `红色木屋地毯`, `红砖壁炉` - and
 * the block printed tiles only: 「可交互的物件 (9,8) (6,8) (4,4) (5,4) (8,4)」. The companion had to guess what stood
 * there, and did: 「可交互物件 (6,6)(6,8)(1,10) 大概是床、壁炉之类」. It then spent two turns moving "this furniture" and two
 * more putting it back, because it never knew which piece it had lifted.
 *
 * WHY `kind` IS THE KEY AND NOT `displayName` ALONE. A family's label already names what its rows are (`作物`,
 * `杂草`), so a name there is a second word for the same thing - and `cropTargets` carries `Cauliflower`, an untranslated
 * data key that would replace 花椰菜 with English. `kind` is the wire saying the rows are NOT one thing (a bed, a table, a
 * rug, a twig), which is exactly the case where the label cannot answer "what is on this tile".
 *
 * RED AT `beef49e8` (the commit this unit started from): every family below printed bare coordinates.
 */
test("named_rows: a tile row that carries a kind prints its own displayName beside the tile", () => {
  const block = (snapshot: Snapshot): string =>
    composeWorldState({ snapshot, revision: 1, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  const families = wireNamedRowFamilies();
  // Refuse to pass on nothing: an empty population agrees with every assertion below.
  assert.ok(families.length >= 2, `examined ${String(families.length)} named row families, too few to be the wire`);
  for (const family of families) {
    // THE ROW STANDS WHERE SHE IS, and that is a property of this fixture rather than of the line: `farmBuildingTargets`
    // is bounded to the Mod's own six-tile envelope (`FAMILY_LOCAL_BOUNDS`), so the round57 bed at `(6,6)` fed to a
    // reading taken at `(64,15)` prints no building at all - correctly, and this test is about the NAME a placed row
    // carries, not about how far one can be seen from. The bed's own tile is the actor's tile here.
    const named = block({
      ...world,
      tile: { x: 6, y: 6 },
      [family]: [{ targetId: "t", kind: "placed_furniture", displayName: "床", location: "FarmHouse", x: 6, y: 6 }],
    } as unknown as Snapshot);
    assert.match(named, /床 \(6,6\)/u, `${family} names the row it printed: ${named}`);

    // A row the Mod could not name prints its tile alone - never the word `undefined`, which is what a composition
    // that interpolates an absent field hands her. Both shapes a nameless row arrives in are covered: no
    // `displayName` member at all, and a blank one.
    for (const row of [
      { targetId: "t", kind: "placed_furniture", location: "FarmHouse", x: 7, y: 6 },
      { targetId: "t", kind: "placed_furniture", location: "FarmHouse", x: 7, y: 6, displayName: "  " },
    ]) {
      const anonymous = block({ ...world, tile: { x: 6, y: 6 }, [family]: [row] } as unknown as Snapshot);
      assert.match(anonymous, /\(7,6\)/u, `${family} still names the tile of an anonymous row: ${anonymous}`);
      assert.equal(/undefined/u.test(anonymous), false, `${family} prints no absent-field word: ${anonymous}`);
    }
  }
  process.stdout.write(`named_rows examined ${String(families.length)} named row families: ${families.join(", ")}\n`);
});

/**
 * A tile family the batch prints has a word, or states why it is not a row here.
 *
 * RED AT `ee16cdac` (the commit this unit started from): `soilTiles` - the whole target list of `till_soil` - was the
 * family with neither, and the companion's only visible ground was `可清的地块`, the hoe-dirt family `till_soil` refuses.
 * Eleven live attempts to clear and plant a strip tilled 15-46 tiles and never once saw the ground it could till.
 */
test("target_family_labels: every tile family the wire publishes has a word, or a stated reason it is not a row", () => {
  const families = wireTileFamilies();
  // Refuse to pass on nothing: an empty population agrees with every assertion below.
  assert.ok(
    families.length >= 55,
    `examined ${String(families.length)} tile families, which is too few to be the wire`,
  );
  const admitted = new Set<string>(SNAPSHOT_KEYS);
  const unpublished = families.filter((family) => !admitted.has(family));
  assert.deepEqual(
    unpublished,
    [],
    `the wire publishes these tile families and SNAPSHOT_KEYS does not admit them: ${unpublished.join(", ")}`,
  );
  const unaccounted = families.filter((family) => !(family in TARGET_FAMILY_LABELS || family in NON_ROW_FAMILIES));
  assert.deepEqual(
    unaccounted,
    [],
    `these wire families carry tile coordinates and neither print a name nor state a reason: ${unaccounted.join(", ")}`,
  );
  const blank = Object.entries(NON_ROW_FAMILIES)
    .filter(([, reason]) => reason.trim() === "")
    .map(([family]) => family);
  assert.deepEqual(blank, [], `these families state no reason at all: ${blank.join(", ")}`);
  // And no word or reason may name a family the wire does not publish: that is an answer to nothing.
  const unknown = [...Object.keys(TARGET_FAMILY_LABELS), ...Object.keys(NON_ROW_FAMILIES)].filter(
    (family) => !admitted.has(family),
  );
  assert.deepEqual(
    unknown,
    [],
    `these labels and reasons name families the wire does not publish: ${unknown.join(", ")}`,
  );
  process.stdout.write(
    `target_family_labels examined ${String(families.length)} tile families of ${String(SNAPSHOT_KEYS.length)} wire keys\n`,
  );
});

/**
 * `till_soil`'s ground, printed for her, in BOTH states the family publishes.
 *
 * The two ground families are separate sentences on purpose: `可清的地块` is the hoe dirt `till_soil` REFUSES (it already
 * has one, so `clear_hoe_dirt` is the action) and this family is the neighbourhood soil in both states - bare ground the
 * Hoe admits and the HoeDirt a earlier till left. A line that named only the first told her the strip was "already
 * tilled but empty" and left her hand-writing coordinates outside it - 27 refusals of
 * `soil_not_diggable:not_map_diggable` in one measured run.
 */
test("soilTiles is a SITE: it prints the ground a hoe may open, and a tilled tile is not one of its rows", () => {
  const snapshot = {
    ...world,
    soilTiles: [
      { x: 65, y: 15 },
      { x: 66, y: 15 },
    ],
    hoeDirtTargets: [
      { targetId: "hoedirt_1", location: "Farm", x: 67, y: 15, watered: false, crop: false },
      { targetId: "hoedirt_2", location: "Farm", x: 68, y: 15, watered: true, crop: true, cropId: "24" },
    ],
  } as unknown as Snapshot;
  const family = nearbyTargetFamilies(snapshot).find((entry) => entry.family === "soilTiles");
  assert.equal(
    family?.label,
    "可锄的地",
    "the family word names the ground a Hoe still admits; the tilled tile is the other family's subject",
  );
  assert.equal(family?.total, 2);
  assert.equal(
    family?.rendered,
    "可锄的地 (65,15) (66,15)",
    "a site row has no state to print: whether a tile is already tilled is another family's fact",
  );
  const text = composeWorldState({ snapshot, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.match(text, /可锄的地 \(65,15\) \(66,15\)/u);
  assert.match(text, /地块 \(67,15\) 已锄/u, "the tilled block keeps its own sentence and says the Hoe was here");
  assert.match(text, /已浇水/u, "and the tilled row states the state its own family publishes");
  assert.match(text, /有作物/u, "including what stands on it");
  // A measured empty family is the answer "there is no soil in reach here", not silence.
  const none = composeWorldState({
    snapshot: { ...world, soilTiles: [] } as unknown as Snapshot,
    revision: 1205,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
  assert.equal(
    nearbyTargetFamilies({ ...world, soilTiles: [] } as unknown as Snapshot).find(
      (entry) => entry.family === "soilTiles",
    )?.rendered,
    undefined,
    "an empty family prints on the counted line, never as a row",
  );
  assert.match(none, /这一带没有：[^\n]*可锄的地/u);
});

/**
 * ROUND80, IN THE SHAPE THE MODEL HAS NOW: THE WORKED BLOCK IS WORK DONE, NOT GROUND TO HOE.
 *
 * The defect was a family that published BOTH soil states - a real-engine probe of a worked 10x3 block came back as 30
 * rows answering `hoeDirt: true`, the line printed 「可锄的地块 (62,18) …」 over them, and the Mod answered
 * `soil_already_tilled` 54 times in eighteen minutes. The fix is structural rather than a word: `soilTiles` publishes
 * only ground the Hoe still admits, so a worked block cannot appear in its rows at all, and the tile itself is
 * `hoeDirtTargets`' subject. This test holds both halves of that.
 */
test("round80_worked_block: a block already under the Hoe is never offered as ground to hoe", () => {
  const worked = Array.from({ length: 30 }, (_, index) => ({
    targetId: `hoedirt_${String(index)}`,
    location: "Farm",
    x: 62 + (index % 10),
    y: 18 + Math.floor(index / 10),
    watered: false,
    crop: false,
  }));
  const text = seedText(seedWorld({ soilTiles: [], hoeDirtTargets: worked }));
  assert.doesNotMatch(
    text,
    /可锄的地 \(\d+,\d+\)/u,
    `no tile of a worked block may be offered as ground to hoe: ${text}`,
  );
  const tilled = text.split("\n").find((entry) => entry.startsWith("地块 ")) ?? "";
  assert.notEqual(tilled, "", `the tilled block reaches the block: ${text}`);
  assert.match(tilled, /\(62,18\)/u, `and every tile of it is named: ${tilled}`);
  assert.match(tilled, /其余 24 格未列出/u, `the cap still counts what it did not name: ${tilled}`);
});

/**
 * ROUND81, ALSO IN THE SHAPE THE MODEL HAS NOW: THE TILE ANSWERS THE DECISION MADE AT IT.
 *
 * `round81`'s first three minutes spent 25 `till_soil` nodes on a 13x3 patch whose every tile was already HoeDirt,
 * because the row said `可种植 true` - a word about planting, in the family whose role in a plan is `till_soil`'s target
 * list. The family that publishes a tilled tile now states the two facts its own actions branch on (watered, occupied),
 * and the site family never names a tilled tile, so the sowing question cannot be read off it at all.
 */
test("round81_tilled_row: the row states the state the Hoe decision is made on", () => {
  const patch = Array.from({ length: 39 }, (_, index) => ({
    targetId: `hoedirt_${String(index)}`,
    location: "Farm",
    x: 58 + (index % 13),
    y: 18 + Math.floor(index / 13),
    watered: index % 2 === 0,
    crop: index % 3 === 0,
    cropId: index % 3 === 0 ? "24" : undefined,
  }));
  const line =
    seedText(seedWorld({ soilTiles: [], hoeDirtTargets: patch }))
      .split("\n")
      .find((entry) => entry.startsWith("地块 ")) ?? "";
  assert.notEqual(line, "", "the tilled family reaches the block");
  assert.equal(
    line.includes("可种植") || line.includes("可锄"),
    false,
    `a row of this family names its own states, not the planting it happens to allow: ${line}`,
  );
  assert.match(line, /已浇水/u, `the water state is stated: ${line}`);
  assert.match(line, /有作物/u, `and whether something stands on it: ${line}`);
  // And the cap still counts what it did not name: 39 rows, six printed.
  assert.match(line, /其余 33 格未列出/u, `the cap counts what it did not print: ${line}`);
});

/** The Mod's own `till_soil` evidence (`TILL_SOIL_EVIDENCE_KEYS`), with the pairs this line reads. */
const soilTilledDetail = (x: number, y: number): string =>
  `location=Farm;target=${String(x)}:${String(y)};before=none;after=HoeDirt;charge_requested=0;charge_applied=0;` +
  `window=${String(x - 1)},${String(y - 1)}:${String(x + 1)},${String(y + 1)};` +
  `changed=${String(x)}:${String(y)};tiles_changed=1;tool_selected=hoe;slot=0;tool_before=hoe;slot_before=0;` +
  `stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2;tool_restored=hoe`;

test("round80_tilled_tile: the tile her own receipt turned under leaves the row list", () => {
  const snapshot = {
    ...world,
    soilTiles: [
      { x: 62, y: 19, hoeDirt: false },
      { x: 63, y: 19, hoeDirt: false },
    ],
  } as unknown as Snapshot;
  const reading = { snapshot, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 };
  const receipt = fact({
    kind: "execution_receipt",
    eventId: "receipt_till_62_19",
    correlationId: "receipt_till_62_19",
    revision: 1206,
    payload: {
      actionId: "till_soil",
      state: "succeeded",
      reasonCode: "soil_tilled",
      // THE TILE TRAVELS TYPED: `till_soil` addresses no row id, so its footprint is the address list, in the Mod's own
      // `x:y` spelling. The detail beside it is the run's log line and no longer an input of this block.
      evidence: { detail: soilTilledDetail(62, 19), evicted: ["62:19"] },
    } as never,
  });
  const proved = provedGoneTargets([receipt]);
  assert.deepEqual([...proved], ["62:19"], "the proof is the tile, in the spelling the Mod's evidence uses");
  const unproved = composeWorldState(reading);
  assert.match(unproved, /\(62,19\)(?! 已锄)/u, `without the receipt the tile is still offered: ${unproved}`);
  const provedState = composeWorldState(reading, undefined, proved);
  const line = provedState.split("\n").find((entry) => entry.startsWith("可锄的地 ")) ?? "";
  assert.notEqual(line, "", `the soil family is printed: ${provedState}`);
  assert.equal(line.includes("(62,19)"), false, `the tile she just tilled is not offered as work: ${line}`);
  assert.match(line, /\(63,19\)(?! 已锄)/u, `the tile she did not touch is still named: ${line}`);
  assert.match(line, /少了 1 格/u, `and the line states what the receipt took out: ${line}`);
  assert.equal(line.includes("其余"), false, `a subtracted row is the proof's, not the cap's omission: ${line}`);
});

/**
 * The morning the seed fact is about: sixty-two tiles under the Hoe, and the seed half of "can I sow" unstated.
 *
 * The fields are the ones the wire really publishes for that morning - `soilTiles` is the `till_soil` target list,
 * `seedTargets` is the empty hoe dirt the Mod pairs with a seed she HOLDS (so it is `[]` until she has one), and
 * `seedSupplyTargets` is published only while `plant_seed` is advertised. `inventoryItemFacts` is absent on purpose:
 * the Mod gates it on eight OTHER capabilities, and `plant_seed` is not one of them, so the pack line she would have read
 * the seeds out of is not there on a reduced action set either.
 */
function seedWorld(overrides: Readonly<Record<string, unknown>> = {}): Snapshot {
  return {
    ...world,
    cropTargets: undefined,
    weedTargets: undefined,
    debrisTargets: undefined,
    rockSourceTargets: undefined,
    inventoryItemFacts: undefined,
    soilTiles: Array.from({ length: 62 }, (_, index) => ({ x: 60 + (index % 20), y: 15 + Math.floor(index / 20) })),
    seedTargets: [],
    ...overrides,
  } as unknown as Snapshot;
}

/** The world block for one snapshot of that morning. */
const seedText = (snapshot: Snapshot): string =>
  composeWorldState({ snapshot, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });

/**
 * A TRUE FACT THAT IS NOT ACTIONABLE: "these sixty-two tiles can be hoed" and no word about seeds.
 *
 * Measured 2026-11-13: `<world-state>` rendered `地块 (62,18) …` 43 times in one run and said nothing about whether
 * she held a seed, so her thinking answered the question itself - `Note 让种地，但我背包似乎没种子？` - never checked, never
 * planned to buy, and she went and chopped trees. The block below also said `这一带没有：…、卖种子的地方`, because
 * `seedSupplyTargets: []` is a row set of (a seed she HOLDS x a shop) and an empty one was read as "no shop is here".
 */
test("seed_shortage: a measured no-seed pack says so, and the block stops calling a seed shop absent", () => {
  const text = seedText(seedWorld({ seedSupplyTargets: [] }));
  assert.match(text, /种子: 0（背包里没有种子）/u, `the block must state the measured zero; it read:\n${text}`);
  assert.ok(
    !text.includes("卖种子的地方"),
    `\`seedSupplyTargets: []\` means she holds no plantable seed, not that no shop is here; the block read:\n${text}`,
  );
  // And the family is not one the row printer speaks for at all: its rows carry no tile of their own.
  assert.equal(
    nearbyTargetFamilies(seedWorld({ seedSupplyTargets: [] })).some((family) => family.family === "seedSupplyTargets"),
    false,
    "a supply row is (held seed x shop) and names no place, so the family must not be rendered as one",
  );
  assert.ok(
    (NON_ROW_FAMILIES.seedSupplyTargets ?? "").trim() !== "",
    "seedSupplyTargets must state the reason it is not a row family",
  );
});

/**
 * The other half: she HAS seeds, and the count reaches her once.
 *
 * Once, because `heldCount` is the Mod's own sum of the published pack rows - two sentences stating it would be one fact
 * with two spellings, and the pack line is the sentence that must give the seed half up: a plantable seed is the one
 * thing in the pack that a tile family is waiting on.
 */
test("seed_held: the seeds she can plant print their own count, once", () => {
  const held = seedWorld({
    inventoryItemFacts: [
      { slot: 0, qualifiedItemId: "(O)388", displayName: "木头", stack: 47 },
      { slot: 4, qualifiedItemId: "(O)472", displayName: "防风草种子", stack: 3 },
    ],
    seedTargets: [{ targetId: "seed_1", slot: 4, x: 65, y: 15, qualifiedItemId: "(O)472", displayName: "防风草种子" }],
    seedSupplyTargets: [
      {
        qualifiedItemId: "(O)472",
        displayName: "防风草种子",
        heldCount: 3,
        shopId: "SeedShop",
        shopDisplayName: "皮埃尔杂货店",
        openNow: true,
        shopLocation: "SeedShop",
      },
    ],
  });
  const text = seedText(held);
  assert.match(text, /种子: 3 防风草种子/u, `the held count must reach the block; it read:\n${text}`);
  // THE MACHINE LINES ARE NOT SPELLINGS OF THE COUNT. The scene-cue line indexes the names a reading holds, and the address
  // line carries the ids; neither states how many seeds she has, so the count is measured on the lines that do.
  const prose = text
    .split("\n")
    .filter((line) => !line.startsWith(SCENE_CUE_HEAD))
    .join("\n");
  assert.equal(
    (prose.match(/防风草种子/gu) ?? []).length,
    1,
    `one fact, one spelling: the pack line must hand the plantable seeds over, and the block read:\n${text}`,
  );
  // `heldCount` absent is NOT zero: the Mod publishes it only when the pack rows were published too.
  const unmeasured = seedText(
    seedWorld({ seedSupplyTargets: [{ qualifiedItemId: "(O)472", displayName: "防风草种子" }] }),
  );
  assert.match(
    unmeasured,
    /种子: 防风草种子（数量未测）/u,
    `an unmeasured count must not print as a number:\n${unmeasured}`,
  );
  assert.doesNotMatch(unmeasured, /种子: 0/u, "a count the Mod did not measure must never render as zero");
});

/**
 * THE MONEY QUESTION, NAMED AS UNMEASURED INSTEAD OF LEFT SILENT.
 *
 * <p>
 * The wire published no balance at all when this was written (`protocol.ts` had no money field), so "can she afford a
 * seed" was a question nothing here was asked. Measured 2026-11-18 (`round67`): she priced a seed at 80 g and concluded
 * 「I have little money」 with nothing to read - an absent number read as a number. The line that carries the seed COUNT
 * is where the gap belongs, because that is the line she reads when deciding whether to walk to town. `money` exists
 * now, so the gap is printed only while that reading is absent - the neighbouring test asserts the derivation.
 * </p>
 * <p>
 * The falsifier is the absent family: `seedSupplyTargets` missing means nobody measured seeds at all, so there is no
 * seed line and no affordability claim on it. A guard that printed the clause on every block would pass the first half
 * while making a claim about a shop that was never read.
 * </p>
 */
test("seed_affordability: the seed line names the money the observation does not carry, and only when it measured seeds", () => {
  // THE GAP IS A SENTENCE, NOT A CODE. It read `（买种子的钱: 未观察 affordability_unknown）`, and a bare `*_unknown`
  // token in the middle of Chinese is the kind of word a run repeats back instead of the fact.
  const gap = /买种子的钱: 未观察/u;
  const held = seedText(
    seedWorld({ seedSupplyTargets: [{ qualifiedItemId: "(O)472", displayName: "防风草种子", heldCount: 3 }] }),
  );
  assert.match(held, gap, `the seed line must name the missing balance; it read:\n${held}`);
  assert.doesNotMatch(held, /affordability_unknown/u, `and it names no machine token: \n${held}`);

  // The measured zero names it too: with no seed in the pack, what one COSTS is the whole question.
  assert.match(seedText(seedWorld({ seedSupplyTargets: [] })), gap);

  // And a family nobody published makes no claim at all: absent is not zero, and it is not "she can afford it" either.
  const nothingMeasured = seedText(seedWorld());
  assert.ok(
    !nothingMeasured.includes("买种子的钱"),
    `an unmeasured seed family must leave the block byte-identical:\n${nothingMeasured}`,
  );
});

/**
 * THE GAP IS DERIVED FROM THE WALLET LINE, NOT APPENDED TO THE SEED LINE.
 *
 * <p>
 * Measured `round88`: `<world-state>` rendered **18 times** and every one carried `金币: 500` (or `535`) beside
 * `种子: 2 花椰菜种子（买种子的钱: 未观察）`. The clause is a claim that the money is UNOBSERVED, and the wallet line above
 * it had just stated it - one fact in two spellings, contradicting each other inside the same paragraph.
 * </p>
 *
 * <p>
 * BOTH READINGS ARE THE ASSERTION, on the same snapshot: with a readable `money` the seed line says nothing about
 * affordability, and without one the gap is there word for word. The unread half is the falsifier - a guard that
 * dropped the clause whenever seeds printed would pass the measured half while turning a silence into a balance.
 * </p>
 */
test("seed_affordability_derived: a measured wallet drops the gap, and an unread one keeps it verbatim", () => {
  const seeds = [{ qualifiedItemId: "(O)190", displayName: "花椰菜种子", heldCount: 2 }];
  const measured = seedText(seedWorld({ money: 500, seedSupplyTargets: seeds }));
  assert.match(measured, /金币: 500/u, `the wallet line states the balance:\n${measured}`);
  assert.match(measured, /种子: 2 花椰菜种子/u, `and the seed count beside it:\n${measured}`);
  assert.doesNotMatch(
    measured,
    /买种子的钱/u,
    `a balance that was read cannot be called unobserved on the next clause:\n${measured}`,
  );

  const unread = seedText(seedWorld({ seedSupplyTargets: seeds }));
  assert.doesNotMatch(unread, /金币/u, `no readable balance means no wallet line:\n${unread}`);
  assert.match(
    unread,
    /种子: 2 花椰菜种子（买种子的钱: 未观察）\n/u,
    `and the gap is stated verbatim when it is true:\n${unread}`,
  );

  // The measured zero follows the same derivation: what one COSTS is the question, and it is answered above when it can be.
  assert.doesNotMatch(seedText(seedWorld({ money: 500, seedSupplyTargets: [] })), /买种子的钱/u);
  assert.match(seedText(seedWorld({ seedSupplyTargets: [] })), /买种子的钱: 未观察/u);
});

/**
 * Degrading to today's bytes: a snapshot that never published the family gets the line it gets now.
 *
 * The golden below is the block this snapshot rendered at `fcfdce40`, before the seed fact existed - captured from the
 * running composer, not retyped from memory.
 */
test("seed_absent: an unmeasured seed family leaves the block byte-identical", () => {
  const text = seedText(seedWorld());
  assert.equal(
    text,
    [
      "<world-state>",
      "世界（revision 1205，刚刚更新）",
      "06:20（清晨）；1年第3天 春季；天气：雨天；位置: 农场；脚下: (64, 15)；手持: 锄头（+2）；体力: 82；血量: 100；身体: 空闲",
      "可锄的地 (64,15) (63,15) (63,16) (64,16) (65,15) (65,16) 其余 56 格未列出",
      "这一带没有：可播种的地",
      "</world-state>",
    ].join("\n"),
    "a snapshot with no seed family must not gain a word: absent is not zero",
  );
});

/**
 * The family cap, made to say what it took.
 *
 * `soilTiles` is the thirteenth family a real farm strip publishes, so the cap that prints twelve is the next place the
 * one ground she can hoe could disappear - and a line that said only `其余 1 类未列出` would leave her unable to tell
 * which family she cannot see. The names cost a few bytes; the earlier silence cost a run.
 */
test("target_family_cap: with thirteen families in reach, the line names the one it left out", () => {
  const families = [
    "soilTiles",
    "cropTargets",
    "itemTargets",
    "machineTargets",
    "fruitTreeTargets",
    "seedTargets",
    "fertilizerTargets",
    "debrisTargets",
    "rockSourceTargets",
    "treeChopSourceTargets",
    "weedTargets",
    "grassTargets",
    "bushTargets",
  ];
  // One tile each, one column further away per family: the composer's own order is nearest first, so the last family
  // listed is the one the cap drops, whatever order the table declares.
  const rows: Record<string, readonly { x: number; y: number }[]> = {};
  families.forEach((family, index) => {
    rows[family] = [{ x: 65 + index, y: 15 }];
  });
  const snapshot = {
    ...world,
    cropTargets: undefined,
    weedTargets: undefined,
    debrisTargets: undefined,
    rockSourceTargets: undefined,
    fruitTreeTargets: undefined,
    ...rows,
  } as unknown as Snapshot;
  assert.equal(
    nearbyTargetFamilies(snapshot).filter((family) => family.rendered !== undefined).length,
    families.length,
    "thirteen families are in reach, so the cap has something to leave out",
  );
  const text = composeWorldState({ snapshot, revision: 1205, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  const printed = text.split("\n").filter((line) => /\(-?\d+,-?\d+\)/u.test(line) && !line.includes("未列出"));
  assert.equal(printed.length, MAX_TARGET_FAMILIES_SHOWN, "the cap prints twelve families and counts the rest");
  assert.match(
    text,
    /其余 1 类未列出：灌木/u,
    "the cap names the family it dropped (`bushTargets`, the farthest of the thirteen)",
  );
  assert.match(text, /可锄的地 \(65,15\)/u, "and soilTiles is one of the twelve that printed");
});

test("otherFarmers is never dropped behind debris families when composeNearbyTargets truncates to twelve lines", () => {
  const terrainFamilies = [
    "soilTiles",
    "cropTargets",
    "itemTargets",
    "machineTargets",
    "fruitTreeTargets",
    "seedTargets",
    "fertilizerTargets",
    "debrisTargets",
    "rockSourceTargets",
    "treeChopSourceTargets",
    "weedTargets",
    "grassTargets",
  ];
  const rows: Record<string, readonly { x: number; y: number }[]> = {};
  terrainFamilies.forEach((family, index) => {
    rows[family] = [{ x: 65 + index, y: 15 }];
  });
  const snapshot = {
    ...world,
    cropTargets: undefined,
    weedTargets: undefined,
    debrisTargets: undefined,
    rockSourceTargets: undefined,
    fruitTreeTargets: undefined,
    ...rows,
    otherFarmers: [{ farmerId: "farmer-1", name: "阿明", x: 90, y: 30, distance: 40 }],
  } as unknown as Snapshot;
  const text = composeWorldState({ snapshot, revision: 1206, ageTurns: 0, ageMs: 0, contentAgeMs: 0 });
  assert.match(text, /旁边的人 \(90,30\) 阿明/u, "nearby farmer stays visible despite 12 closer terrain families");
  assert.match(text, /其余 1 类未列出：草丛/u, "the cap drops the farthest terrain family instead of otherFarmers");
});

test("nearbyTargetFamilies reads the snapshot it is given, and says which families it did not measure", () => {
  const families = nearbyTargetFamilies(world);
  const crops = families.find((family) => family.family === "cropTargets");
  assert.equal(crops?.total, 2);
  assert.equal(crops?.rendered, "作物 Cauliflower (63,14) Cauliflower (62,14)");
  // A PUBLISHED EMPTY FAMILY IS A MEASURED ZERO, and it prints on the empty line rather than as a row. The zero this used
  // to be read off is gone with the split it belonged to, so the reading is taken from the seed family
  // of a world that holds none.
  const seeds = nearbyTargetFamilies(seedWorld()).find((family) => family.family === "seedTargets");
  assert.equal(seeds?.total, 0, "a published empty family is a measured zero");
  assert.equal(seeds?.rendered, undefined, "and prints on the empty line rather than as a row");
  assert.equal(
    families.some((family) => family.family === "chests"),
    false,
    "a family the snapshot does not carry is not measured, and must not print",
  );
});

test("the composed delivery is deterministic: the same batch renders the same bytes", () => {
  assert.equal(richBrief(), richBrief());
});

/**
 * `observe_result_chars` and `observe_unchanged_revision_answers`, measured through the real tool.
 *
 * The baseline is `round44`'s own: 31 calls, median 20,980 characters, 648,059 in total, 81.1% of every tool-result byte
 * in the run - spent asking the Mod for a world the turn's batch already carried in 28 of those 31 calls.
 */
test("observe_result_chars: the observation answer is the state block, and an unchanged revision is one line", async () => {
  const state: Record<string, unknown> = {
    connected: true,
    sessionId: "session_1",
    capabilities: [],
    catalogRegistrations: [],
    catalogRevision: 3,
    enabledActionIds: [],
    snapshot: { ...world, revision: 1205 },
    latestReceipt: null,
    latestReasonCode: null,
  };
  const connection = {
    scope: { integrationId: "stardew", saveId: "save_1", worldId: "world_1", playerId: "player_1" },
    module: {},
    state,
    async observe() {
      return state.snapshot;
    },
  };
  const tool = createStardewObservationTools(connection as never).find(
    (candidate) => candidate.name === "stardew_observe",
  );
  assert.ok(tool !== undefined, "stardew_observe must be mounted");

  const answers: string[] = [];
  let revision = 1205;
  for (let call = 0; call < 31; call += 1) {
    // Two thirds of the calls find a new revision, one third find the one they already stated - the shape round44's
    // 28-of-31 measurement describes.
    if (call % 3 !== 2) revision += 1;
    state.snapshot = { ...world, revision };
    const result = await tool.execute("t", {}, new AbortController().signal, () => {}, {} as never);
    answers.push(result.content[0]?.type === "text" ? result.content[0].text : "");
  }

  const lengths = answers.map((answer) => answer.length).sort((left, right) => left - right);
  const median = lengths[Math.floor(lengths.length / 2)] ?? 0;
  const total = lengths.reduce((sum, value) => sum + value, 0);
  const unchanged = answers.filter((answer) => answer.startsWith("自 revision ")).length;
  process.stdout.write(
    `observe_result_chars median ${String(median)} total ${String(total)} over ${String(answers.length)} calls ` +
      `(round44 baseline median 20980, total 648059 over 31)\n`,
  );
  process.stdout.write(`observe_unchanged_revision_answers ${String(unchanged)}/${String(answers.length)}\n`);

  assert.equal(unchanged, 10, "every observation that found the revision it already stated answered in one line");
  assert.ok(
    median < 20_980 / 4,
    `the observation answer is ${String(median)} chars at the median, against round44's 20,980-char dump`,
  );
  assert.ok(answers.every((answer) => answer.startsWith("<world-state>") || answer.startsWith("自 revision ")));
});

/**
 * A FAILURE LINE CARRIES BOTH HALVES OF A REFUSAL: the Mod's sentence AND its evidence.
 *
 * Measured at `516e2559`: `failureWords` printed `hint ?? detail`, so a node carrying both reached her with the short
 * sentence alone - and the numbers that make a refusal actionable (`owner=Pierre;owner_tile=4,17;actor_tile=5,19;
 * radius=1`) are exactly what the detail holds and the hint never repeats. A refusal she cannot decode is a refusal she
 * answers by guessing, and that guess is where an invented world fact comes from.
 *
 * The population is the fixture's own nodes: every one carrying a non-empty `reasonDetail` must reach
 * `<execution-result>`, whatever else it carries, and the count is asserted so a fixture that stopped carrying details
 * fails here instead of passing with nothing to examine.
 */
test("execution_result_evidence: every settled node's refusal detail reaches the model beside its hint", () => {
  const detail = "owner=Pierre;owner_tile=4,17;actor_tile=5,19;radius=1";
  // Past the ceiling, deliberately: the Mod's journal refuses a refusal detail over 512 characters, so this one cannot
  // arrive through the bridge - and when one does, the line must say it was cut rather than print a partial coordinate
  // list as the whole one.
  const longDetail = `${"far=".repeat(130)}end`;
  const nodes = [
    {
      nodeId: "n01",
      actionId: "water_crop",
      state: "failed",
      reasonCode: "npc_in_the_way",
      hint: "请 Pierre 让开",
      reasonDetail: detail,
    },
    // A detail with NO hint: the evidence is all this node has to say for itself.
    {
      nodeId: "n02",
      actionId: "shop_purchase",
      state: "failed",
      reasonCode: "out_of_stock",
      reasonDetail: "item=(O)388;stock=0",
    },
    // A hint with NO detail: the fallback must not be lost by the change that keeps both.
    { nodeId: "n03", actionId: "till_soil", state: "cancelled", reasonCode: "stopped", hint: "被打断了" },
    // Neither: the reason code alone is the whole account the Mod gave.
    { nodeId: "n04", actionId: "harvest_crop", state: "rejected", reasonCode: "not_ready" },
    // Past the bound: printed up to it, with the cut named rather than silent.
    { nodeId: "n05", actionId: "plant_seed", state: "failed", reasonCode: "blocked", reasonDetail: longDetail },
  ];
  const text = composeFactBrief({
    inputs: [],
    snapshot: undefined,
    events: [
      fact({
        kind: "world_fact",
        eventId: "program_settled_evidence",
        semanticKind: "program_settled",
        payload: { total: nodes.length, counts: { succeeded: 0 }, nodes },
      }),
    ],
    locale: "zh-CN",
  });
  const opened = text.indexOf("<execution-result>");
  const block = opened === -1 ? "" : text.slice(opened, text.indexOf("</execution-result>"));
  assert.notEqual(opened, -1, "the fixture's programme must render one <execution-result> block");

  const withDetail: readonly Readonly<{ nodeId: string; reasonDetail: string }>[] = nodes.flatMap((node) =>
    typeof node.reasonDetail === "string" && node.reasonDetail.trim() !== ""
      ? [{ nodeId: node.nodeId, reasonDetail: node.reasonDetail }]
      : [],
  );
  assert.equal(
    withDetail.length,
    3,
    "the fixture must carry nodes with a refusal detail, or this gate examines nothing (blocked, not green)",
  );
  for (const node of withDetail) {
    const expected = node.reasonDetail.trim();
    const ceiling = MODEL_FIELD_CEILINGS.reasonDetail;
    const message =
      `${node.nodeId}: its refusal detail ${JSON.stringify(expected)} never reaches the model; the line it should be ` +
      `in says ${JSON.stringify(block)}`;
    if (expected.length <= ceiling) {
      // Inside the producer's own bound, the detail IS the whole fact and prints as the Mod wrote it.
      assert.ok(block.includes(expected), message);
      continue;
    }
    // Past it, no prefix prints: a prefix of a value reads as a whole fact and is not one. The field is named instead,
    // and the assertions after this loop read the name it is given.
    assert.equal(
      block.includes(expected.slice(0, 40)),
      false,
      `${node.nodeId}: no prefix of an over-ceiling detail prints`,
    );
  }

  // BOTH, NOT ONE INSTEAD OF THE OTHER: the node that carries a sentence and its evidence prints the two of them.
  assert.ok(block.includes("请 Pierre 让开"), "n01's hint is the sentence");
  assert.ok(block.includes(detail), "and n01's detail is its evidence, not a casualty of the sentence");
  // The cut is NAMED. A silent truncation would be the same defect one layer down: she would read a partial coordinate
  // list as the whole one.
  assert.ok(!block.includes(longDetail), "n05's detail is bounded, not printed whole");
  // AND IT IS NOT A PREFIX OF THE VALUE: `far=far=far=…` cut at the ceiling is a token that looks like a fact and is not
  // one, so a field that cannot fit whole is withheld by name and measured.
  assert.ok(
    block.includes(`[field_over_ceiling:${String(longDetail.length)}:${String(MODEL_FIELD_CEILINGS.reasonDetail)}]`),
    "n05's one over-long field is named as withheld, with the length the Mod wrote and the ceiling it met",
  );
  assert.ok(
    !block.includes(longDetail.slice(0, 40)),
    "and none of its value is printed, because a 40-character prefix of it is the shape that reads as a whole fact",
  );
  // AND THE HALVES THAT ARE ALONE STAY: a detail without a hint, a hint without a detail, and a node with neither.
  assert.ok(block.includes("item=(O)388;stock=0"), "n02's detail is its whole account");
  assert.ok(block.includes("被打断了"), "n03's hint survives, and no detail was invented for it");
  assert.ok(block.includes("not_ready"), "n04 is explained by the Mod's own code");
});

/**
 * One Host source file, read from the repository rather than from the compiled artifact.
 *
 * The suite runs emitted JavaScript out of a flat `dist-test`, so `import.meta.url` names no `.ts` - and the point of the
 * gate below is to read what the WRITER says, not what it compiled to.
 */
function hostSource(name: string): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(directory, "src", name);
    if (existsSync(candidate)) return readFileSync(candidate, "utf8");
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`host/src/${name} was not found from ${import.meta.url}`);
    directory = parent;
  }
}

/**
 * One batch whose single Mod-authored field carries exactly `value`, for the field-ceiling gate below.
 *
 * A node field rides a settled programme; a receipt's evidence rides an execution receipt. Nothing else is in the batch,
 * so the text that comes back is that one field and the words around it.
 */
function composedField(field: ModelVisibleField, value: string): string {
  if (field === "evidence") {
    return composeFactBrief({
      inputs: [],
      snapshot: undefined,
      events: [
        fact({
          kind: "execution_receipt",
          eventId: "receipt_ceiling",
          payload: {
            actionId: "water_crop",
            state: "rejected",
            reasonCode: "not_adjacent",
            evidence: { detail: value },
          },
        }),
      ],
      locale: "zh-CN",
    });
  }
  return composeFactBrief({
    inputs: [],
    snapshot: undefined,
    events: [
      fact({
        kind: "world_fact",
        eventId: "program_settled_ceiling",
        semanticKind: "program_settled",
        payload: {
          total: 1,
          counts: { succeeded: 0 },
          nodes: [{ actionId: "for_each", state: "failed", reasonCode: "blocked", [field]: value }],
        },
      }),
    ],
    locale: "zh-CN",
  });
}

/**
 * TRUNCATED ENUMERATION IS SILENT - unless the line says what it left out, and unless it left out nothing the wire had
 * already bounded.
 *
 * <p>
 * THE DEFECT THIS CLOSES, measured 2026-11-11 (`round45`): every failed `for_each` hint reached this file between 169 and
 * 255 characters and every one of their details between 480 and 507, all against ONE flat 160-character ceiling. Thirty
 * cuts in one run's model-visible text - and the ledger (`decided=18;succeeded=0;…;omitted=0`, ~100 characters) survived
 * every one of them, so what fell off was exactly the per-code tail that says WHICH rows failed and why, sliced mid-token.
 * </p>
 *
 * <p>
 * POPULATION, from the writer rather than from a list: every field name the Host hands to `boundedField`, read out of
 * the source of every module that calls it and printed below. It must equal the declared ceilings both ways - a field
 * printed under no ceiling, and a ceiling for a field nothing prints, are both drift. The node fields' ceilings are then
 * checked against the WIRE's own numbers (`protocol.ts`), because a Host ceiling below the producer's bound is the
 * ceiling that cut these.
 * </p>
 *
 * <p>
 * PROPERTY, per field: at the ceiling it prints whole; one character over, it is cut AND named with the length the Mod
 * wrote and the ceiling it met, so a partial enumeration can never read as a complete one.
 * </p>
 */
test("truncated_enumeration_is_silent: each field prints whole to its producer's bound, and a cut is named", () => {
  // The table lives in `model-field-budget.ts` and its CALLERS are wherever a Mod-authored field is printed, so the
  // population is read from both: a call in a module this list forgot is the drift this gate exists to name.
  const bounded = new Set(
    ["model-field-budget.ts", "fact-brief.ts"]
      .flatMap((name) => [...hostSource(name).matchAll(/boundedField\("(\w+)"/gu)])
      .map((match) => match[1] ?? "")
      .filter((name) => name !== ""),
  );
  const declared = Object.keys(MODEL_FIELD_CEILINGS);
  assert.ok(bounded.size > 0, "the writer calls boundedField at all, or this gate examines nothing");
  assert.deepEqual(
    [...bounded].sort(),
    [...declared].sort(),
    `the writer bounds ${[...bounded].sort().join(", ")} and MODEL_FIELD_CEILINGS declares ` +
      `${[...declared].sort().join(", ")}; a field printed under no declared ceiling - or a ceiling for a field nothing ` +
      "prints - is drift in this table, and the count examined is " +
      String(bounded.size),
  );

  const protocol = hostSource("extensions/stardew/bridge/protocol.ts");
  const wireBounds: Readonly<Record<string, number>> = Object.freeze({
    hint: Number(/value\.hint\.length <= (\d+)/u.exec(protocol)?.[1]),
    reasonDetail: Number(
      /MAX_BODY_PROGRAM_REFUSAL_DETAIL_LENGTH = (\d+)/u.exec(
        hostSource("bridge-protocol/program-node-vocabulary.ts"),
      )?.[1],
    ),
  });

  for (const field of declared as readonly ModelVisibleField[]) {
    const ceiling = MODEL_FIELD_CEILINGS[field];
    assert.ok(
      Number.isInteger(ceiling) && ceiling > 0,
      `${field}: its ceiling is a positive integer (${String(ceiling)})`,
    );

    const atCeiling = "位".repeat(ceiling);
    const whole = composedField(field, atCeiling);
    assert.ok(
      whole.includes(atCeiling),
      `${field}: a value at its own ceiling (${String(ceiling)} characters) must reach the model WHOLE; the text says ` +
        JSON.stringify(whole),
    );
    assert.equal(
      whole.includes("over_ceiling"),
      false,
      `${field}: a value at its own ceiling is not a cut, so nothing here may be marked as one`,
    );

    const overCeiling = `${atCeiling}位`;
    const cut = composedField(field, overCeiling);
    assert.ok(
      cut.includes(`[field_over_ceiling:${String(overCeiling.length)}:${String(ceiling)}]`),
      `${field}: a value over the ceiling is withheld by name - the length the Mod wrote and the ceiling it met - so a ` +
        `partial value never reads as the whole one; the text says ${JSON.stringify(cut)}`,
    );
    assert.equal(
      cut.includes(atCeiling.slice(0, 8)),
      false,
      `${field}: and no prefix of the value is printed, because a prefix of a value is the shape that reads as a whole ` +
        "fact and is not one (measured: a 254-character proof sliced at 160 ended mid-value)",
    );

    const wire = wireBounds[field];
    if (wire === undefined) continue;
    assert.equal(
      Number.isNaN(wire) ? undefined : wire,
      ceiling,
      `${field}: its ceiling must be the bound the WIRE already enforces (protocol.ts says ${String(wire)}) - a smaller ` +
        "one cuts a frame that arrived valid, which is exactly how round45 lost every for_each ledger tail",
    );
  }

  assert.equal(
    Object.keys(MODEL_FIELD_CEILINGS).length,
    bounded.size,
    `examined ${String(bounded.size)} model-visible fields; every one of them is asserted above`,
  );
});

/**
 * THE SHARE IS DERIVED FROM THE LINE IT PROTECTS, not written beside a comment that claims a measurement.
 *
 * <p>
 * `evidence: 160` was a hand-written number whose docblock called it "the Host's own measured share of one
 * `<world-facts>` line" - a measurement of OTHER lines, not a share of the bound any of them is held to. Nothing tied it
 * to the delivery it was a share OF, so it could not be re-derived when that bound moved, and it did not move while
 * receipt evidence grew to 200-600 characters. This gate is the tie: the published number must be the derivation's own
 * value, computed here from the same two constants the delivery already uses.
 * </p>
 *
 * <p>
 * THE ARITHMETIC IS ASSERTED, not restated: `MAX_BATCH_BYTES` from `event-pump.ts` (the delivery's own bound) over
 * `MAX_WORLD_FACT_LINES` (how many lines the block names) is one line's share, and a line carries two of these fields
 * (`failureWords` joins a node's `hint` and `reasonDetail`), so one field's share is half. A drift in either constant
 * reddens this by name - which is the point: the number is not free to disagree with the bound it exists to stay inside.
 * </p>
 */
test("evidence_ceiling_is_derived: the published share is the derivation's own value", () => {
  const lineShare = Math.floor(MAX_BATCH_BYTES / MAX_WORLD_FACT_LINES);
  const derived = derivedEvidenceCeiling();
  process.stdout.write(
    `evidence ceiling published ${String(MODEL_FIELD_CEILINGS.evidence)} · derived ${String(derived)} · ` +
      `line share ${String(lineShare)} of MAX_BATCH_BYTES ${String(MAX_BATCH_BYTES)} over ${String(MAX_WORLD_FACT_LINES)} ` +
      `lines\n`,
  );
  assert.ok(Number.isInteger(derived) && derived > 0, `the derivation has to produce a length: ${String(derived)}`);
  assert.equal(
    MODEL_FIELD_CEILINGS.evidence,
    derived,
    "`MODEL_FIELD_CEILINGS.evidence` is published as a literal so the Mod's census can parse it, and it must equal what " +
      "`derivedEvidenceCeiling()` computes from `MAX_BATCH_BYTES` and `MAX_WORLD_FACT_LINES` - otherwise the published " +
      `number has stopped being the derivation (published ${String(MODEL_FIELD_CEILINGS.evidence)}, derived ` +
      `${String(derived)})`,
  );
  assert.ok(
    derived < lineShare,
    `one field may not spend a whole line's share (${String(derived)} against ${String(lineShare)}): a line carries two of ` +
      "them beside the action, its state and its reason code",
  );
});

/**
 * A CUT KEEPS WHOLE FIELDS, AND NAMES WHAT IT DROPPED.
 *
 * <p>
 * A receipt's evidence is `k=v;k=v` (`ToolActionEvidence.Compose`) - proof facts, each of which is either true as written
 * or meaningless. Measured 2026-11-11: a 254-character proof was sliced at the 160-character ceiling, which ended mid-value
 * (`stamina_bef`), and the only thing the line then added was the byte arithmetic of the budget. So the reader got a token
 * that looks like a fact and is not one, and was told the length of what it lost rather than what it lost.
 * </p>
 *
 * <p>
 * PROPERTY, and it is the one that cannot be reintroduced by a later change to the cut: what a truncated line prints is a
 * set of WHOLE fields of the Mod's detail, byte for byte, in the order `DECISION_FIELD_RANK` declares and then the
 * producer's own; and the tail NAMES the fields it did not print (counting only the ones it had no room to name). A
 * field that alone exceeds the ceiling is withheld by name, never sliced - asserted over every declared field above.
 * </p>
 */
test("truncated_evidence_keeps_whole_fields: a cut shows whole k=v fields and names the ones it dropped", () => {
  // The two fields a reader acts on sit at the END, which is the shape `round63` had: a cut that keeps the producer's
  // first fields would drop both, and one that keeps a prefix of the TEXT would print half of one.
  const fields = [
    "location=Farm",
    "target=58,9",
    "before=none",
    "after=HoeDirt",
    "stamina_before=270",
    "stamina_after=268.4",
    "stamina_delta=1.6",
    "expected_stamina_cost=2",
    "tool=hoe",
    "tool_power=0",
    "charge=0",
    "footprint=58,9|59,9",
    "tilled=true",
    "slot=0",
    "category=hoe",
    "tool_restored=true",
    "revision=1205",
    "observer=mod",
    "water_before=40",
    "water_after=39",
    "fertilizer_before=none",
    "fertilizer_after=none",
    "blocker_occupant=twig@58,9",
    "clears_with=remove_placed_item(stamina:2,tool:target_requirement,turns:1)",
  ];
  const detail = fields.join(";");
  assert.ok(
    detail.length > MODEL_FIELD_CEILINGS.evidence,
    `the fixture must be past the evidence ceiling (${String(detail.length)} against ` +
      `${String(MODEL_FIELD_CEILINGS.evidence)}), or this gate examines no cut at all`,
  );

  const rendered = renderedEvidence(detail);
  const notice = dropNotice(rendered);
  assert.notEqual(
    notice.named.length,
    0,
    `a cut must NAME the whole fields it did not show; the line says ${JSON.stringify(rendered)}`,
  );

  const shown = keptFields(rendered);
  // THE ORDER, derived from the rank rather than restated: every ranked field first in the rank's own order, then the
  // remaining fields in the order their producer wrote them.
  const rankedFirst = DECISION_FIELD_RANK.flatMap((name) => fields.filter((field) => field.startsWith(`${name}=`)));
  const expectedOrder = [
    ...rankedFirst,
    ...fields.filter((field) => !DECISION_FIELD_RANK.some((name) => field.startsWith(`${name}=`))),
  ];
  assert.deepEqual(
    shown,
    expectedOrder.slice(0, shown.length),
    "what a cut prints is whole fields in the rank's order and then the producer's - byte for byte, not a prefix of the " +
      "text, and never the producer's order alone",
  );
  assert.deepEqual(
    shown.slice(0, 2),
    ["blocker_occupant=twig@58,9", "clears_with=remove_placed_item(stamina:2,tool:target_requirement,turns:1)"],
    "the two fields a decision needs come before everything else: what stands there, then what removes it",
  );
  assert.ok(
    shown.length > 0 && shown.length < fields.length,
    `the fixture must be cut some of the way (${String(shown.length)} of ${String(fields.length)} fields shown)`,
  );
  for (const field of shown)
    assert.match(
      field,
      /^[a-z_]+=[^;]+$/u,
      `every printed field is a whole k=v, never half of one: ${JSON.stringify(field)}`,
    );
  assert.equal(
    notice.named.length + notice.unnamed,
    fields.length - shown.length,
    "and the tail accounts for exactly the whole fields it did not show",
  );
  for (const name of notice.named)
    assert.ok(
      fields.some((field) => field.startsWith(`${name}=`)),
      `every name the tail states is one of the fields it withheld, whole: ${JSON.stringify(name)}`,
    );
  assert.ok(
    rendered.length <= MODEL_FIELD_CEILINGS.evidence,
    `the line stays inside its own ceiling, tail included (${String(rendered.length)} characters)`,
  );

  // NO FIELD IS EVER SLICED, ANYWHERE IN THE WRITER: the cut this test replaced was one `text.slice(0, ceiling)` inside the
  // one function every Mod-authored field goes through, so a byte slice reappearing there would reintroduce the defect for
  // all three fields at once. Read from the source, because the assertion is about the writer and not about one value.
  assert.equal(
    /text\.slice\(0, ceiling\)/u.test(hostSource("model-field-budget.ts")),
    false,
    "no Mod-authored field is cut at a byte offset: a field is printed whole or withheld by name",
  );
});

/**
 * DESTRUCTIVE REFUSAL SENTENCE REACHES THE MODEL.
 *
 * <p>
 * The sentence exists because `no_safe_clear:crop:scythe_crop` is a dead end to a reader: it says a swing was withheld and
 * never says that the tile is HER planting, that the scythe levels it, or that `harvest_crop` is how a crop is taken. The
 * clearing declaration carries it (`FarmhandClearingDeclaration.RefusalDetail`), the Mod writes it into the refused row's
 * `detail` and, for a pass that failed as a unit, into that node's `reasonDetail`.
 * </p>
 *
 * <p>
 * MEASURED 2026-11-11 (`round45`): it did not arrive. Three rows were refused for that code, the node settled `failed`, and
 * `scythe_crop levels it` appears ZERO times in the bundle - not in the Mod's journal, not in the model's text. The strings
 * below are that run's own: the 251-character hint and the 494-character `reasonDetail` the pass wrote. Two layers hid the
 * sentence. The pass spent its 512 characters on the enumeration and skipped the sentence silently; this file then cut the
 * first 160 characters of BOTH fields, and a field whose whole purpose is its tail cannot be read from its head.
 * </p>
 *
 * <p>
 * So this is the Host's half, on the run's real strings: both fields reach the model whole. The second case is the same
 * ledger with the declaration's sentence written after it - where the pass now writes it, because the sentence is what
 * cannot yield - and asserts it arrives. The Mod's half is `EveryDestructiveClearanceSentenceSurvivesAFullEnumeration`.
 * </p>
 */
test("destructive_refusal_sentence_reaches_the_model: a refused destructive row delivers its sentence", () => {
  const round45Hint =
    "decided=18;succeeded=0;failed=0;refused=3;not_matched=15;left_alone=0;deferred=0;stopped=0;omitted=0;no_safe_clear:crop:scythe_crop=3;no_rule_matched:ground_58_9=1;no_rule_matched:ground_59_9=1;no_rule_matched:weed_58_10=1;no_rule_matched:rock_59_10=1";
  const round45Detail =
    "decided=18;succeeded=0;failed=0;refused=3;not_matched=15;left_alone=0;deferred=0;stopped=0;omitted=0;no_safe_clear:crop:scythe_crop=3;no_rule_matched:ground_58_9=1;no_rule_matched:ground_59_9=1;no_rule_matched:weed_58_10=1;no_rule_matched:rock_59_10=1;no_rule_matched:ground_58_11=1;no_rule_matched:ground_59_11=1;no_rule_matched:ground_60_11=1;no_rule_matched:grass_58_12=1;no_rule_matched:rock_59_12=1;no_rule_matched:ground_60_12=1;no_rule_matched:rock_58_13=1;no_rule_matched:ground_59_13=1";
  const sentence =
    "The crop on this tile is one you planted: scythe_crop levels it and loses the harvest, and harvest_crop is the action that resolves a crop.";
  // The ledger both fields lead with - the run's own prefix, not a re-typing of it.
  const ledger = round45Detail.slice(0, round45Detail.indexOf(";no_safe_clear"));

  const textFor = (hint: string, reasonDetail: string): string =>
    composeFactBrief({
      inputs: [],
      snapshot: undefined,
      events: [
        fact({
          kind: "world_fact",
          eventId: "program_settled_round45",
          semanticKind: "program_settled",
          payload: {
            total: 1,
            counts: { succeeded: 0 },
            nodes: [
              {
                nodeId: "n01",
                actionId: "for_each",
                state: "failed",
                reasonCode: "no_safe_clear:crop:scythe_crop",
                hint,
                reasonDetail,
              },
            ],
          },
        }),
      ],
      locale: "zh-CN",
    });

  // 1. THE RUN'S OWN WORDS, WHOLE. The per-code tail is the part that says WHICH rows failed, and it is the part the
  //    160-character ceiling took.
  const real = textFor(round45Hint, round45Detail);
  assert.ok(
    real.includes(round45Hint),
    `the 251-character hint must reach the model whole, tail included; the text says ${JSON.stringify(real)}`,
  );
  assert.ok(
    real.includes(round45Detail),
    `the 494-character detail must reach the model whole - it is inside the 512 the Mod declares; the text says ` +
      JSON.stringify(real),
  );
  assert.equal(
    real.includes("over_ceiling"),
    false,
    "neither field is over a ceiling, so neither may be marked as cut",
  );

  // 2. AND THE SENTENCE. A refused destructive row's sentence rides the channel its terminal state uses - the node's
  //    `reasonDetail`, because a failed node's row table is dropped (ADR-006).
  const withSentence = textFor(round45Hint, `${ledger};${sentence}`);
  assert.ok(
    withSentence.includes(sentence),
    `the declaration's sentence must reach the model; the text says ${JSON.stringify(withSentence)}`,
  );
  assert.ok(withSentence.includes(round45Hint), "and it must not cost the ledger the hint carries");
});

/**
 * A CUT KEEPS THE FIELDS A DECISION NEEDS, AND NAMES EVERY FIELD IT DROPPED.
 *
 * <p>
 * THE DEFECT, measured 2026-11-13 (`round63`). A `fish_here` refusal at Farm carried sixteen fields; the two a reader
 * acts on - `blocker_occupant=twig@69,31` (what stands there) and
 * `clears_with=remove_placed_item(stamina:2,tool:target_requirement,turns:1)` (the published action that removes it) -
 * were fields 11 and 13, and the writer kept the FIRST whole fields up to the ceiling. So the line showed her
 * `footprint=1` and `clear_step=twig@69,31` and neither fact, and its only trace was `…[fields_not_shown:8]`: a count
 * that says something is missing and nothing about what. She had the scythe, aimed at a twig, cut an unnamed weed at
 * `67:29` instead, and `remove_placed_item` - the one action whose `Clears` declaration names a twig - was never tried.
 * </p>
 *
 * <p>
 * TWO PROPERTIES, because the defect has two halves. First, IMPORTANCE IS NOT THE PRODUCER'S WRITING ORDER: the fields a
 * decision needs are declared once (`DECISION_FIELD_RANK`, `model-field-budget.ts`) and come first, so no ranked field
 * may be dropped while an unranked one is kept. That is what `footprint` present beside an absent `clears_with` broke.
 * Second, A CUT NAMES WHAT IT DROPPED: a reader who is told a field is missing can ask for it, and the whole failure was
 * that she was told a COUNT.
 * </p>
 *
 * <p>
 * POPULATION, from the authority rather than from a list of cases. (1) The run's own two `round63` detail strings, quoted
 * from `tools/_multiday_routine-round63-live-runner.log` (`BRIDGE_FACT` rows). (2) EVERY evidence literal the Host
 * declares it validates, read out of `stardew-completion-contracts.ts`'s own `declaredCompletionEvidence` field lists -
 * 76 lists, 847 field entries - so a field vocabulary added tomorrow is examined without an edit here, at three values
 * widths (1, 9 and 40 characters) because the interesting boundary is wherever a cut lands inside a list. (3) The
 * `fish_here` string again with fourteen narration fields appended, which is over every ceiling: the case where a cut is
 * unavoidable and the order has to decide.
 * </p>
 *
 * <p>
 * THE COUNTS ARE PRINTED and an empty population is a failure: `evidence strings examined N · over budget M · cut
 * mid-value K · decision fields dropped D · unnamed drops U`. `K` is the same rule the writer has held since a
 * 254-character proof was sliced at 160 and ended `stamina_bef` - a printed field is a whole field of the input, never a
 * prefix of one.
 * </p>
 */
test("evidence_cut_keeps_the_decision_fields: the fields a reader acts on survive, and a cut names the rest", () => {
  const round63FishNoApproach =
    "target=71,30;actor=69,28;reach=1;approach=none;standable_neighbour=unreachable;standable_tiles=1;footprint=1;" +
    "clear_step=twig@69,31;stand_at=69,30;remaining_clears=1;blocker_occupant=twig@69,31;" +
    "clears_with=remove_placed_item(stamina:2,tool:target_requirement,turns:1);blocker_target=blocker_not_published;" +
    "candidates=750;described=8;blocked_by=range:reach:2";
  const round63SweepPartial =
    "location=Farm;target=69,31;before_occupant=twig;after_occupant=twig;named_moved=false;arc_tiles=16;" +
    "arc_sweepable=1;arc_clear=13;changed=67:29:weed;tiles_changed=1;tool_selected=scythe;slot=4;" +
    "tool_before=fishing_rod;slot_before=5;stamina_before=270;stamina_after=270;stamina_delta=0;" +
    "expected_stamina_cost=0;tool_restored=fishing_rod";
  // The narration a refusal of this shape carries AFTER the answer, which is the case a cut has to decide about.
  const fishWithNarration =
    `${round63FishNoApproach};weather=clear;season=spring;day=12;hour=0610;player_name=Amy;` +
    "farm_name=Meadow;save_id=xyzzy;difficulty=normal;money=1200;total_money_earned=4000;deepest_mine_level=5;" +
    "days_played=13;friendship_best=4";

  const contractsSource = hostSource("extensions/stardew/stardew-completion-contracts.ts");
  const constantArrays = new Map<string, string>();
  for (const match of contractsSource.matchAll(
    /const\s+([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=\s*(?:Object\.freeze\()?\s*\[(?<body>[^\]]*)\]/gu,
  ))
    constantArrays.set(match[1] ?? "", match.groups?.body ?? "");
  const evidenceFieldNamesIn = (list: string, seen: ReadonlySet<string> = new Set<string>()): readonly string[] =>
    [...list.matchAll(/"([a-zA-Z0-9_.]+)"|\.\.\.([A-Z][A-Z0-9_]*)/gu)].flatMap((token) => {
      const literal = token[1];
      if (literal !== undefined) return [literal];
      const name = token[2] ?? "";
      if (seen.has(name)) throw new Error(`declaredCompletionEvidence spread cycle through ${name}`);
      const body = constantArrays.get(name);
      if (body === undefined) throw new Error(`declaredCompletionEvidence spreads unknown constant ${name}`);
      return evidenceFieldNamesIn(body, new Set([...seen, name]));
    });
  const declared = [
    ...contractsSource.matchAll(/declaredCompletionEvidence\(\s*[A-Za-z_.]+,\s*\[(?<list>[^\]]*)\]/gu),
  ].map((match) => evidenceFieldNamesIn(match.groups?.list ?? ""));
  assert.ok(
    declared.length > 0 && declared.every((fields) => fields.length > 0),
    "the Host's own evidence declarations are the population, or this gate examines nothing",
  );

  const population: string[] = [round63FishNoApproach, round63SweepPartial, fishWithNarration];
  for (const fields of declared)
    for (const width of [1, 9, 40]) population.push(fields.map((name) => `${name}=${"v".repeat(width)}`).join(";"));

  const ranked = new Map(DECISION_FIELD_RANK.map((name, index) => [name, index]));
  const midValue: string[] = [];
  const droppedDecision: string[] = [];
  const unnamedDrops: string[] = [];
  const silentCuts: string[] = [];
  let overBudget = 0;

  for (const detail of population) {
    const input = detail.split(";");
    if (input.length === 0) continue;
    if (new Set(input.map(nameOf)).size !== input.length)
      throw new Error(`this population entry repeats a field name, so "which field" would be ambiguous: ${detail}`);
    const rendered = renderedEvidence(detail);
    const kept = keptFields(rendered);
    const notice = dropNotice(rendered);
    const shown = kept.map(nameOf);
    if (detail.length > MODEL_FIELD_CEILINGS.evidence) overBudget += 1;

    for (const entry of kept)
      if (!input.includes(entry))
        midValue.push(
          `model_field_truncated_mid_value:${nameOf(entry)}:${String(MODEL_FIELD_CEILINGS.evidence)}:${entry}`,
        );

    const dropped = input.filter((entry) => !kept.includes(entry));
    if (dropped.length !== notice.named.length + notice.unnamed)
      unnamedDrops.push(
        `model_field_dropped_unnamed:${dropped.map(nameOf).join(",")}:${String(MODEL_FIELD_CEILINGS.evidence)}:` +
          `named ${notice.named.join(",") || "none"} + ${String(notice.unnamed)}`,
      );
    // A cut that drops NAMEABLE fields and names NONE of them tells a reader that something is missing and nothing
    // about what. A cut whose every dropped entry is a refused row's sentence has no field name to state, and the count
    // is the most it can honestly say.
    if (dropped.some((entry) => entry.includes("=")) && notice.named.length === 0)
      silentCuts.push(
        `model_field_dropped_silently:${dropped.map(nameOf).join(",")}:${String(MODEL_FIELD_CEILINGS.evidence)}`,
      );
    const keptUnranked = shown.filter((name) => !ranked.has(name));
    for (const entry of dropped)
      if (ranked.has(nameOf(entry)) && keptUnranked.length > 0)
        droppedDecision.push(
          `model_field_dropped_decision_field:${nameOf(entry)}:${String(MODEL_FIELD_CEILINGS.evidence)}:` +
            `kept ${keptUnranked.join(",")}`,
        );
  }

  process.stdout.write(
    `evidence strings examined ${String(population.length)} · over budget ${String(overBudget)} · cut mid-value ` +
      `${String(midValue.length)} · decision fields dropped ${String(droppedDecision.length)} · unnamed drops ` +
      `${String(unnamedDrops.length)} · silent cuts ${String(silentCuts.length)}\n`,
  );
  assert.ok(population.length > 0, "a census that examines nothing agrees with itself");
  assert.deepEqual(midValue, [], "no printed field may be a prefix of one the Mod wrote");
  assert.deepEqual(unnamedDrops, [], "a cut must account for every field it dropped");
  assert.deepEqual(silentCuts, [], "a cut must NAME the fields it dropped, not count them");
  assert.deepEqual(droppedDecision, [], "a field a decision needs may not be dropped while narration is kept");

  // THE DEFECT ITSELF, in the run's own words: the answer is in the line, and so is the reason it is there.
  const answer = renderedEvidence(round63FishNoApproach);
  assert.ok(
    answer.includes("blocker_occupant=twig@69,31"),
    `the blocker has to reach her - it is what stands on the tile she aimed at; the line says ${JSON.stringify(answer)}`,
  );
  assert.ok(
    answer.includes("clears_with=remove_placed_item(stamina:2,tool:target_requirement,turns:1)"),
    `and the published action that removes it, or the refusal is undecodable; the line says ${JSON.stringify(answer)}`,
  );
  // AND THE OTHER DIRECTION: a value inside the ceiling loses nothing, and says nothing was dropped.
  const short = "target=71,30;actor=69,28;reach=1";
  assert.equal(
    renderedEvidence(short),
    short,
    "a detail inside the ceiling is printed whole: no field dropped, no notice to read",
  );
});

/**
 * EVERY NAME THE RANK HOISTS IS STILL A FIELD A PRODUCER EMITS.
 *
 * <p>
 * A rank name that no producer writes is worse than absent: it silently hoists nothing, and the next reader believes the
 * answering field is protected when it is not. So the population is the Mod's own production sources - the `*.cs` files
 * under `integrations/stardew`, tests excluded - and the property is that each declared name is still spelled as a
 * `name=` key somewhere in them. A producer that renames its blocker field reddens this BY NAME, which is the moment to
 * change the rank rather than the moment to notice a wrong cut in a run.
 * </p>
 */
test("decision_field_rank_names_a_producer: every ranked field is still one the Mod writes", () => {
  const keys = producerEvidenceKeys();
  assert.ok(
    keys.size > 100,
    `the Mod's production sources carry the evidence vocabulary; examined ${String(keys.size)}`,
  );
  const orphans = DECISION_FIELD_RANK.filter((name) => !keys.has(name));
  process.stdout.write(
    `ranked fields examined ${String(DECISION_FIELD_RANK.length)} of ${String(keys.size)} producer keys · ` +
      `without a producer ${String(orphans.length)}\n`,
  );
  assert.deepEqual(orphans, [], "a ranked name no producer writes hoists nothing, and hides that behind a declaration");
});

/** Every `name=` key the Mod's production sources spell, read from the C# that composes the details. */
function producerEvidenceKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  const skip = new Set(["tests", "bin", "obj", "action-development"]);
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) walk(path);
      } else if (entry.name.endsWith(".cs")) {
        for (const match of readFileSync(path, "utf8").matchAll(/(?:^|[;"+\s])([a-z][a-z0-9_]{2,})=(?=[{"$])/gmu))
          keys.add(match[1] ?? "");
      }
    }
  };
  walk(join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), "integrations", "stardew"));
  return keys;
}

/** One evidence detail's field name. */
function nameOf(entry: string): string {
  const at = entry.indexOf("=");
  return at <= 0 ? entry : entry.slice(0, at);
}

/**
 * What the receipt line shows of one evidence detail, as the model reads it.
 *
 * THE DETAIL PRINTS ON THE ADDRESS LINE, after the fact's own label and its `reasonCode=`, joined to the rest of the
 * address with a FULL-WIDTH separator (`ADDRESSABLE_FACTS_HEAD`). It used to print inside the sentence's parentheses, which
 * is why this helper sliced between `（` and `）`; the sentence stopped carrying it on 2026-11-19 and the slice moved with
 * it. The detail's own separators stay ASCII `;`, so `keptFields` still splits it into the Mod's fields.
 */
function renderedEvidence(detail: string): string {
  const text = composedField("evidence", detail);
  const head = text.indexOf(ADDRESSABLE_FACTS_HEAD);
  assert.ok(head >= 0, `the delivery printed no address line, so the detail is not in the message at all: ${text}`);
  const line = text.slice(head + ADDRESSABLE_FACTS_HEAD.length).split("\n")[0] ?? "";
  const marker = line.indexOf("reasonCode=");
  assert.ok(
    marker >= 0,
    `the address line carries no reasonCode, so this reader is looking at the wrong field: ${line}`,
  );
  return line.slice(line.indexOf("；", marker) + 1);
}

/** The whole fields a rendered detail keeps, with any notice already removed. */
function keptFields(rendered: string): readonly string[] {
  const body = rendered.replace(/…\[[^\]]*\]$/u, "");
  return body === "" ? [] : body.split(";");
}

/**
 * The `…[dropped:…]` tail: the fields it names, and how many it could only count.
 *
 * One spelling for the reader and one for this reader: `<name>,<name>+<n>` names the ones it had room for and counts the
 * rest, `<n>` alone is a cut with no room for any name. A tail of any OTHER shape - `…[fields_not_shown:8]`, which is
 * what this line said until the count was replaced by the names - names nothing and counts nothing, so the gate reads it
 * as a silent cut rather than as a pass.
 */
function dropNotice(rendered: string): { named: readonly string[]; unnamed: number } {
  const match = /…\[dropped:(?<body>[^\]]*)\]$/u.exec(rendered);
  if (match === null) return { named: [], unnamed: 0 };
  const body = match.groups?.body ?? "";
  if (/^\d+$/u.test(body)) return { named: [], unnamed: Number(body) };
  const parts = body.split(",");
  const tail = /^(?<name>[^+]*)\+(?<count>\d+)$/u.exec(parts[parts.length - 1] ?? "");
  if (tail === null) return { named: parts, unnamed: 0 };
  const named = tail.groups?.name === "" ? parts.slice(0, -1) : [...parts.slice(0, -1), tail.groups?.name ?? ""];
  return { named, unnamed: Number(tail.groups?.count) };
}

/**
 * A SETTLEMENT THAT SAYS "DONE" AND NEVER SAYS WHAT IS LEFT.
 *
 * <p>
 * Measured `round69` (`tools/_multiday-routine-round69-live-runner.log`): healthy on every reading - `carried 24 ·
 * consumed 24 · lost 0 · held 0`, `travel_postcondition_mismatch 0`, `due 0`, `nothing_pending 0` - with real work
 * (`weeds_cut 6`, `crop_harvested 3`, `rock_source_broken`, `worked 6`), one script of 16 nodes, and then **2.8 minutes
 * idle**: nothing pending, nothing owed, nothing to read. She cleared six weeds out of a field that has more, read
 * `16/16 步做成了`, and answered "done" - because the one thing every settlement omitted was the remainder of the
 * chore it had just finished.
 * </p>
 *
 * <p>
 * THE REMAINDER IS DERIVED, NEVER RE-READ. The population it is taken from is the reading this very message already
 * carries (`<world-state>`, from the same `Snapshot`), and the tiles to subtract are the ones the settlement's own
 * node rows prove were worked (`tile` on a single node, the pass's own row table for a `for_each`). No world query is
 * made to answer it - a second read would disagree with the settlement it sits beside, and the number would be a
 * different number than the answer it explains. What the Mod must supply is the one thing the Host cannot derive:
 * WHICH family the step's work consumes, published as the node's `chore` field (its descriptor's own `TargetFamily`, a
 * declaration and not a read).
 * </p>
 *
 * <p>
 * THE PROPERTY IS TWO-SIDED. An answer states the remaining work of its own kind when there is some, and states that
 * there is none when there is not: a settlement that always says 还有 is as wrong as one that never does, and it is
 * the second that cost the 2.8 minutes. A third answer is legal and must be NAMED rather than silent - a settlement
 * composed with no reading, or one whose nodes name no chore, says `还剩多少未测` and why. `silent` counts the
 * settlements that say nothing at all, and any one of them fails, naming the program.
 * </p>
 *
 * <p>
 * POPULATION, from the authority: every row family the wire publishes (`TARGET_FAMILY_LABELS`) is settled three ways -
 * one tile worked out of `ROWS`, every tile worked, and a family the reading does not carry - so a family added
 * tomorrow is examined without an edit here. Plus the `round69` shape itself (six of twenty) replayed, and the two
 * unmeasurable shapes.
 * </p>
 */
test("a_settlement_does_not_say_what_is_left: every settlement states its own remainder, or says none", () => {
  const ROWS = 5;
  const families = Object.keys(TARGET_FAMILY_LABELS);

  /** A reading that carries `rows` tiles of ONE family, all of them at y=40, spread along x from 80. */
  const readingWith = (family: string, rows: number) => ({
    snapshot: {
      revision: 7,
      location: "Farm",
      discoveryRadius: 6,
      tile: { x: 80, y: 40 },
      [family]: Array.from({ length: rows }, (_, index) => ({
        targetId: `${family}_${String(index)}`,
        x: 80 + index,
        y: 40,
      })),
    } as unknown as Snapshot,
    revision: 7,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });

  /**
   * One settled plan whose steps all worked tiles of `family`, on the first `worked` of them.
   *
   * THE FAMILY IS FED IN BOTH FORMS THE MOD WRITES IT IN, because both reach her: the typed field
   * (`BodyProgramJournalNode.Chore`, which the reader reads) and the clause on the receipt's own detail (which a run's log
   * shows and every other reader still reads). A fixture carrying only the string would pass against a reader that had
   * quietly gone back to scanning it.
   */
  const settlement = (
    family: string,
    worked: number,
    total: number,
    programId: string,
    origin: Readonly<{ x: number; y: number }> = { x: 80, y: 40 },
  ): WorldFact =>
    fact({
      kind: "world_fact",
      eventId: `program_settled_${programId}`,
      semanticKind: "program_settled",
      payload: {
        total,
        counts: { succeeded: worked },
        nodes: Array.from({ length: worked }, (_, index) => ({
          nodeId: `n${String(index)}`,
          actionId: "cut_weeds",
          state: "succeeded",
          tile: { x: origin.x + index, y: origin.y },
          evidence: `weeds_cut;tile=${String(origin.x + index)},${String(origin.y)};count=1;chore=${family};steps=2;folded=accepted@tile=80,40`,
          chore: family,
        })),
      },
    });

  const compose = (events: readonly WorldFact[], reading: ReturnType<typeof readingWith> | undefined): string =>
    composeFactBrief({ inputs: [], snapshot: reading, events, locale: "zh-CN" });

  const examined: string[] = [];
  const statesRemainder: string[] = [];
  const saysNone: string[] = [];
  const saysUnmeasured: string[] = [];
  const silent: string[] = [];

  /** THE ONE READING OF ONE ANSWER: does it state a remainder, none, or a named cannot-measure - or nothing? */
  const classify = (
    programId: string,
    text: string,
    family: string | undefined,
    remaining: number | undefined,
  ): void => {
    examined.push(programId);
    const clause = remainderClause(text);
    if (clause === undefined) {
      silent.push(`${programId}:no clause`);
      return;
    }
    if (remaining === undefined) {
      if (clause.includes("未测")) saysUnmeasured.push(programId);
      else silent.push(`${programId}:clause says nothing about what could not be measured`);
      return;
    }
    if (remaining === 0) {
      if (
        !clause.includes("没剩") ||
        (family !== undefined && !clause.includes(TARGET_FAMILY_LABELS[family] ?? family))
      )
        silent.push(`${programId}:should say none for ${String(family)}, says ${JSON.stringify(clause)}`);
      else saysNone.push(programId);
      return;
    }
    if (!clause.includes(`${String(remaining)} 处`)) {
      silent.push(`${programId}:should state ${String(remaining)} left, says ${JSON.stringify(clause)}`);
      return;
    }
    if (family !== undefined && !clause.includes(TARGET_FAMILY_LABELS[family] ?? family)) {
      silent.push(`${programId}:does not name the family ${String(family)}, says ${JSON.stringify(clause)}`);
      return;
    }
    statesRemainder.push(programId);
  };

  for (const family of families) {
    const label = TARGET_FAMILY_LABELS[family] ?? family;
    // (a) ONE TILE WORKED OF MANY: the family the plan touched still has `ROWS - 1` in the same reading.
    classify(
      `${family}:partial`,
      compose([settlement(family, 1, 1, `plan_partial_${family}`)], readingWith(family, ROWS)),
      family,
      ROWS - 1,
    );
    // (b) EVERY TILE WORKED: the reading still shows them all, and the answer must say the chore is finished - the
    //     falsifier for "a settlement that always says there is more".
    classify(
      `${family}:complete`,
      compose([settlement(family, ROWS, ROWS, `plan_complete_${family}`)], readingWith(family, ROWS)),
      family,
      0,
    );
    // (c) THE READING DOES NOT CARRY THE FAMILY: it cannot be measured, and saying so is not silence.
    classify(
      `${family}:unmeasured`,
      compose(
        [settlement(family, 1, 1, `plan_unmeasured_${family}`)],
        readingWith(family === "cropTargets" ? "weedTargets" : "cropTargets", 0),
      ),
      undefined,
      undefined,
    );
    // (d) NO READING AT ALL: the same answer, from the other reason.
    classify(
      `${family}:no_reading`,
      compose([settlement(family, 1, 1, `plan_no_reading_${family}`)], undefined),
      undefined,
      undefined,
    );
    assert.ok(label.length > 0, `the family ${family} has no label, so no sentence could name it`);
  }

  // (e) THE ROUND69 SHAPE, REPLAYED: six `cut_weeds` nodes out of the twenty weeds this reading carries. That is the
  //     batch whose `16/16 步做成了` cost 2.8 idle minutes, and the remainder is what it never said.
  const round69 = compose([settlement("weedTargets", 6, 16, "plan_round69", { x: 60, y: 15 })], {
    snapshot: world,
    revision: 1205,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
  const round69Clause = remainderClause(round69);
  classify("round69", round69, "weedTargets", 14);

  const report =
    `settlements examined ${String(examined.length)} · states-the-remainder ${String(statesRemainder.length)} · ` +
    `says-none ${String(saysNone.length)} · says-unmeasured ${String(saysUnmeasured.length)} · silent ${String(silent.length)}`;
  assert.ok(examined.length > 0, `${report} - an empty population agrees with itself`);
  assert.deepEqual(silent, [], `${report}\nthese settlements never say what is left: ${silent.join("; ")}`);
  assert.ok(statesRemainder.length > 0 && saysNone.length > 0, `${report} - both polarities must be produced`);
  assert.ok(
    round69Clause?.includes("(68,15)") === true,
    `the remainder must say WHERE the work is, not only how much; the clause is ${JSON.stringify(round69Clause)}`,
  );
});

/** The remainder clause of one composed answer, or undefined when the answer has none. */
function remainderClause(text: string): string | undefined {
  const at = text.indexOf("剩下的：");
  if (at < 0) return undefined;
  const end = text.indexOf("\n", at);
  return text.slice(at, end < 0 ? undefined : end);
}

/**
 * A SETTLEMENT NAMES ITS CHORE AS A FIELD, AND THIS READER NEVER SCANS A STRING FOR IT.
 *
 * <p>
 * `round73` measured what scanning costs: the Mod minted `chore=<family>` 205 times in one session and all nine remainders
 * the run delivered said `未测（这一份结算没说是哪一类活）`, because the reader looked for the clause with a separator the
 * funnel did not use. The clause is still minted - a run's log shows it, and every other reader still reads it - but the
 * settlement's own family now arrives TYPED (`BodyProgramJournalNode.Chore`), and this file reads only that.
 * </p>
 *
 * <p>
 * THE PROPERTY IS TWO-SIDED, AND BOTH SIDES ARE THE POINT. A node carrying the field is counted whatever its strings say
 * - a detail with a space in it, a reordered pair, or a clause naming a DIFFERENT family cannot move the answer. A node
 * whose strings name a family but which carries no field is `未测`, because a fallback to the string would keep the second
 * spelling alive for ever, and a second spelling is a disagreement scheduled for later rather than a safety net.
 * </p>
 *
 * <p>
 * Population, from the authority: every family the wire publishes (`TARGET_FAMILY_LABELS`), so a family added tomorrow is
 * examined here without an edit.
 * </p>
 */
test("a_chore_is_read_from_its_field: a settlement names its chore without any string being scanned", () => {
  const ROWS = 3;
  // `SettlementChoreSeamTests.RoundSeventyOneHead`: the `crop_harvested` detail `round71` printed, transcribed. It carries
  // no chore clause at all, which is what a settlement whose family is stated in the field alone looks like.
  const HARVEST_DETAIL =
    "location=Farm;target=crop_2a7e1fd59d0206a0;tile=60,9;crop=474;item=(O)190;native_path_return=true";

  /** A reading carrying `ROWS` tiles of ONE family, the first of them worked by every settlement below. */
  const readingOf = (family: string) => ({
    snapshot: {
      revision: 7,
      location: "Farm",
      discoveryRadius: 6,
      tile: { x: 80, y: 40 },
      [family]: Array.from({ length: ROWS }, (_, index) => ({
        targetId: `${family}_${String(index)}`,
        x: 80 + index,
        y: 40,
      })),
    } as unknown as Snapshot,
    revision: 7,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });

  /** One settled programme of one node, as the digest publishes it. */
  const settled = (programId: string, node: Readonly<Record<string, unknown>>): WorldFact =>
    fact({
      kind: "world_fact",
      eventId: `program_settled_${programId}`,
      semanticKind: "program_settled",
      payload: { total: 1, counts: { succeeded: 1 }, nodes: [node] },
    });

  /** The remainder clause of one settlement of `node`, against a reading that carries one family's rows. */
  const clauseFor = (programId: string, node: Readonly<Record<string, unknown>>, family: string): string =>
    remainderClause(
      composeFactBrief({
        inputs: [],
        snapshot: readingOf(family),
        locale: "zh-CN",
        events: [settled(programId, node)],
      }),
    ) ?? "";

  const families = Object.keys(TARGET_FAMILY_LABELS);
  const findings: string[] = [];
  let read = 0;
  let honest = 0;

  for (const family of families) {
    const label = TARGET_FAMILY_LABELS[family] ?? family;
    const named = { nodeId: "n0", actionId: "harvest_crop", state: "succeeded", tile: { x: 80, y: 40 } };

    // (a) THE FIELD ALONE: the detail says nothing about a chore, and the settlement's remainder still names the family.
    const fieldOnly = clauseFor(`plan_field_${family}`, { ...named, evidence: HARVEST_DETAIL, chore: family }, family);
    if (fieldOnly.includes("2 处") && fieldOnly.includes(label)) read += 1;
    else findings.push(`${family}:field-only ${JSON.stringify(fieldOnly)}`);

    // (b) AND THE STRINGS CANNOT MOVE IT. This detail has a space in the clause (`chore =`), its pairs are reordered, and
    // the family it names is a DIFFERENT one - the three shapes a scanning reader answered differently on.
    const otherFamily = family === "cropTargets" ? "weedTargets" : "cropTargets";
    const hostile = `tile = 60,9 ; chore = ${otherFamily} ; crop=474 ; chore=${otherFamily}`;
    const unscannable = clauseFor(`plan_hostile_${family}`, { ...named, evidence: hostile, chore: family }, family);
    if (
      !(unscannable.includes("2 处") && unscannable.includes(label)) ||
      unscannable.includes(TARGET_FAMILY_LABELS[otherFamily] ?? otherFamily)
    )
      findings.push(`${family}:unscannable ${JSON.stringify(unscannable)}`);
    else read += 1;

    // (c) A `partially_succeeded` step proved part of its work, so it names its chore exactly as a success does.
    const partial = clauseFor(
      `plan_partial_${family}`,
      { ...named, state: "partially_succeeded", evidence: HARVEST_DETAIL, chore: family },
      family,
    );
    if (partial.includes("2 处") && partial.includes(label)) read += 1;
    else findings.push(`${family}:partial ${JSON.stringify(partial)}`);

    // (d) NO FALLBACK: this node's strings name the family the old way, in both of the shapes a settlement can state it,
    // and carry no field. A reader that fell back to the string would count a family the Mod never typed.
    const stringsOnly = clauseFor(
      `plan_strings_${family}`,
      {
        ...named,
        evidence: `${HARVEST_DETAIL};chore=${family};steps=1`,
        postconditionVerification: `for_each_pass:decided=1:succeeded=1:left_alone=0:omitted=0:chore=${family}`,
      },
      family,
    );
    if (stringsOnly.includes("未测（这一份结算没说是哪一类活）")) honest += 1;
    else findings.push(`${family}:strings-only ${JSON.stringify(stringsOnly)}`);

    // (e) THE STATE RULE SURVIVES THE FIELD: a step that proved no effect finished no chore, whatever the frame says.
    const unproved = clauseFor(
      `plan_unproved_${family}`,
      { ...named, state: "failed", evidence: HARVEST_DETAIL, chore: family },
      family,
    );
    if (unproved.includes("未测（这一份结算没说是哪一类活）")) honest += 1;
    else findings.push(`${family}:unproved ${JSON.stringify(unproved)}`);
  }

  // (f) A REAL HARVEST IS COUNTED, not merely un-refused: one crop off a three-crop reading says TWO left.
  const round73 = clauseFor(
    "plan_round73",
    {
      nodeId: "n0",
      actionId: "harvest_crop",
      state: "succeeded",
      tile: { x: 80, y: 40 },
      evidence: HARVEST_DETAIL,
      chore: "cropTargets",
    },
    "cropTargets",
  );
  const report =
    `families ${String(families.length)} · clauses read ${String(read)} · honest-未测 ${String(honest)} · ` +
    `findings ${String(findings.length)}`;
  process.stdout.write(`${report}\n`);

  assert.deepEqual(findings, [], `${report}\nthese clauses read the settlement wrongly: ${findings.join("; ")}`);
  assert.ok(families.length > 0 && read > 0 && honest > 0, `${report} - both sides of the property must be produced`);
  assert.ok(
    round73.includes("2 处") && round73.includes(TARGET_FAMILY_LABELS.cropTargets ?? "cropTargets"),
    `round73's own harvest settlement must say how much of its chore is left; the clause is ${JSON.stringify(round73)}`,
  );
});

/**
 * THE STRING FORM STAYS, AND IT CANNOT DRIFT FROM THE TYPED FIELD.
 *
 * <p>
 * The clause `chore=<family>` still ships on a receipt's `evidence.detail` and on a pass's `for_each_pass:` verdict line,
 * and other readers still read it - so it must keep naming the SAME family the typed field carries. That can only be
 * guaranteed at the producer: the family is one value (`ChoreFamilyOf` for an action, `PassChoreFamily` for a pass), and
 * both strings spell it through one function. A second place that spelled `chore=<family>` would be two authors of the
 * same fact, one edit apart - which is exactly how the scan this unit deleted came to be confident about the wrong string.
 * </p>
 */
test("the_chore_clause_is_spelled_once_for_both_forms: both strings come from the function the field's family comes from", () => {
  const definitions = modSource("src/Core/Policy/FarmhandActionDefinitions.cs");
  assert.match(
    definitions,
    /public static string\? ChoreClause\(string\? family\) =>\s*family is null \? null : \$"\{ChoreField\}=\{family\}";/u,
    "FarmhandActionCatalog.ChoreClause is the ONE spelling of `chore=<family>`, from the family it is given",
  );
  for (const file of ["farmhandexecutioncontroller.cs", "src/Core/BodyPrograms/RouteReenteringBodyProgramExecutor.cs"])
    assert.ok(
      modSource(file).includes("FarmhandActionCatalog.ChoreClause("),
      `${file} spells the clause itself instead of calling FarmhandActionCatalog.ChoreClause, so its string can name a family the typed field does not`,
    );
});

/** One file of the Mod's production source, read from the repository - the suite itself runs emitted JavaScript. */
function modSource(relative: string): string {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const path = join(root, "integrations", "stardew", relative);
  assert.ok(
    existsSync(path),
    `the Mod's source this gate compares the reader against is not at ${path}; a reader nobody can check against its producer is the defect, not the guard`,
  );
  return readFileSync(path, "utf8");
}

test("fishingAdmitsHere=false explains map-wide non-fishability instead of listing waterTargets as locally absent", () => {
  const disallowed = composeWorldState({
    revision: 10,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
    snapshot: {
      ...seedWorld({ waterTargets: [], cropTargets: [] }),
      location: "Farm",
      fishingAdmitsHere: false,
    },
  });
  assert.match(disallowed, /钓鱼:\s*当前地图不允许钓鱼/u);
  assert.doesNotMatch(disallowed, /这一带没有：[^\n]*可下竿的水面/u);
  // ONE CROP FAMILY: the empty line names it once, and the label no longer claims the rows are only the harvestable ones.
  assert.match(disallowed, /这一带没有：[^\n]*作物/u);
  assertReportsWithoutInstructing(disallowed, "fishingAdmitsHere=false world-state");

  const allowedButFar = composeWorldState({
    revision: 11,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
    snapshot: {
      ...seedWorld({ waterTargets: [] }),
      location: "Town",
      fishingAdmitsHere: true,
    },
  });
  assert.doesNotMatch(allowedButFar, /当前地图不允许钓鱼/u);
  assert.match(allowedButFar, /这一带没有：[^\n]*可下竿的水面/u);

  const withheld = composeWorldState({
    revision: 12,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
    snapshot: {
      ...seedWorld({ waterTargets: [] }),
      location: "Farm",
      fishingAdmitsHere: true,
      waterTargetsOmitted: 881,
    },
  });
  assert.match(withheld, /钓鱼:\s*这张图有 881 个可下竿水面/u);
  assert.doesNotMatch(withheld, /先走到岸边再下竿/u);
  assert.doesNotMatch(withheld, /去别的地图水域下竿/u);
  assert.match(withheld, /无可行走抵达的站立岸边/u);
  assert.doesNotMatch(withheld, /这一带没有：[^\n]*可下竿的水面/u);
});

test("partner_presence_edge surfaces specific micro-edges in <world-facts> instead of an opaque reference", () => {
  const fromFactEdges = composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 20, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: [
      fact({
        kind: "world_fact",
        eventId: "partner_presence_edge_1",
        semanticKind: "partner_presence_edge",
        payload: {
          kind: "partner_presence_edge",
          timeOfDay: 1810,
          edgeKinds: ["stamina_drop"],
          actors: ["MockPlayer"],
          edges: ["MockPlayer 体力 充足(normal)->偏低(low)"],
          asked: 1,
        },
        gameTime: "1810",
        revision: 20,
      }),
    ],
    partnerObservationDigest:
      "edges: -2s MockPlayer 体力 充足(normal)->偏低(low); spans: MockPlayer@Farm(10,12) idle 12s",
    locale: "zh-CN",
  });
  const worldFactsSection = fromFactEdges.slice(
    fromFactEdges.indexOf("<world-facts>"),
    fromFactEdges.indexOf("</world-facts>"),
  );
  assert.match(worldFactsSection, /MockPlayer 体力 充足\(normal\)->偏低\(low\)/u);
  assertReportsWithoutInstructing(worldFactsSection, "partner_presence_edge world-facts");

  const fallbackFromDigest = composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 21, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: [
      fact({
        kind: "world_fact",
        eventId: "partner_presence_edge_2",
        semanticKind: "partner_presence_edge",
        payload: { kind: "partner_presence_edge", timeOfDay: 1820 },
        gameTime: "1820",
        revision: 21,
      }),
    ],
    partnerObservationDigest: "edges: -3s MockPlayer 帽子 未戴->草帽; spans: MockPlayer@Farm(10,12) idle 8s",
    locale: "zh-CN",
  });
  const fallbackSection = fallbackFromDigest.slice(
    fallbackFromDigest.indexOf("<world-facts>"),
    fallbackFromDigest.indexOf("</world-facts>"),
  );
  assert.match(fallbackSection, /MockPlayer 帽子 未戴->草帽/u);
  assertReportsWithoutInstructing(fallbackSection, "partner_presence_edge fallback world-facts");
});

test("composeTurnRecallContext derives structured triggers, post-transition edges, held items, villagers, and weather cleanly", () => {
  const world = {
    revision: 30,
    location: "Town",
    tile: { x: 20, y: 30 },
    timeOfDay: 1120,
    dayOfMonth: 8,
    seasonIndex: 0,
    year: 1,
    weather: "rain",
    actionable: true,
    cropTargets: [{ targetId: "c1", x: 1, y: 2, cropId: "24", displayName: "草莓", readyForHarvest: true }],
    otherFarmers: [
      {
        playerId: "2002",
        location: "Town",
        x: 21,
        y: 30,
        name: "MockPlayer",
        facing: "west",
        heldQualifiedItemId: "(O)395",
        heldDisplayName: "咖啡",
        doing: "idle",
        emote: "none",
        hatDisplayName: "草帽",
        shirtDisplayName: "none",
        pantsDisplayName: "none",
        bootsDisplayName: "none",
        staminaBand: "normal",
        caughtDisplayName: "none",
        witnessedNpcEvents: [],
      },
    ],
    villagerWhereabouts: [
      {
        targetId: "v1",
        npcName: "Penny",
        displayName: "潘妮",
        location: "Town",
        x: 22,
        y: 30,
        inCurrentLocation: true,
      },
      {
        targetId: "v2",
        npcName: "Robin",
        displayName: "罗宾",
        location: "ScienceHouse",
        x: 5,
        y: 5,
        inCurrentLocation: false,
      },
    ],
  } as unknown as Snapshot;

  const recall = composeTurnRecallContext({
    inputs: [
      { source: "player_text", inputId: "in-1", text: "我回来啦，你今天怎么样", locale: "zh-CN", timestampMs: 1000 },
    ],
    snapshot: { snapshot: world, revision: 30, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: [
      fact({
        kind: "world_fact",
        eventId: "pe_1",
        semanticKind: "partner_presence_edge",
        payload: { kind: "partner_presence_edge" },
        gameTime: "1120",
        revision: 30,
      }),
    ],
    pendingEdges: [
      {
        atMs: 900,
        actor: "MockPlayer",
        kind: "outfit",
        detail: "帽子 晴雨帽->草帽",
        to: "草帽",
        postValues: ["草帽"],
      },
    ],
    locale: "zh-CN",
  });

  assert.deepEqual(recall.triggers, ["player_input", "partner_presence_edge"]);
  assert.equal(recall.companionBusy, false);
  assert.equal(recall.playerText, "我回来啦，你今天怎么样");
  assert.equal(recall.sceneFresh, true);
  assert.ok(recall.sceneCues.includes("草莓"));
  assert.ok(recall.weatherCues.includes("雨天"));
  assert.ok(recall.weatherCues.includes("下雨"));
  assert.ok(recall.cues.includes("镇上"));
  assert.ok(recall.cues.includes("草莓"));
  assert.ok(recall.cues.includes("咖啡"));
  assert.ok(recall.cues.includes("草帽"));
  assert.ok(recall.cues.includes("潘妮"));
  assert.equal(recall.cues.includes("罗宾"), false);
  assert.equal(recall.cues.includes("晴雨帽"), false);

  const axeRecall = composeTurnRecallContext({
    inputs: [],
    snapshot: {
      snapshot: {
        ...world,
        otherFarmers: [
          {
            ...world.otherFarmers![0]!,
            heldQualifiedItemId: "(T)CopperAxe",
            heldDisplayName: "铜斧",
          },
        ],
      } as unknown as Snapshot,
      revision: 31,
      ageTurns: 1,
      ageMs: 1000,
      contentAgeMs: 1000,
    },
    events: [],
    locale: "zh-CN",
  });
  assert.equal(axeRecall.sceneFresh, false);
  assert.ok(axeRecall.cues.includes("铜斧"));
  assert.ok(axeRecall.cues.includes("斧头"));

  const outfitAndStaminaRecall = composeTurnRecallContext({
    inputs: [],
    snapshot: {
      snapshot: {
        ...world,
        exhausted: true,
        stamina: 12,
      } as unknown as Snapshot,
      revision: 32,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
    },
    events: [],
    pendingEdges: [
      {
        atMs: 950,
        actor: "MockPlayer",
        kind: "outfit",
        detail: "衣着 -> 草帽、条纹水手服、太空靴",
        to: "条纹水手服",
        postValues: ["none", "草帽", "条纹水手服", "太空靴"],
      },
      {
        atMs: 1000,
        actor: "MockPlayer",
        kind: "exertion",
        detail: "体力 normal->low",
        to: "low",
        postValues: ["low"],
      },
    ],
    locale: "zh-CN",
  });
  assert.ok(outfitAndStaminaRecall.cues.includes("条纹水手服"));
  assert.ok(outfitAndStaminaRecall.cues.includes("太空靴"));
  assert.ok(outfitAndStaminaRecall.cues.includes("体力低"));
  assert.ok(outfitAndStaminaRecall.cues.includes("力竭"));
  assert.equal(outfitAndStaminaRecall.cues.includes("low"), false);
  assert.equal(outfitAndStaminaRecall.cues.includes("none"), false);

  const zeroCrowRecall = composeTurnRecallContext({
    inputs: [],
    snapshot: {
      snapshot: world as unknown as Snapshot,
      revision: 33,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
    },
    events: [
      fact({
        kind: "world_fact",
        eventId: "cf_zero",
        semanticKind: "crop_field_ledger",
        payload: { day: 3, lost: 0, lostToCrow: 0, lostUnattributed: 0 },
        revision: 33,
      }),
    ],
    locale: "zh-CN",
  });
  assert.equal(zeroCrowRecall.cues.includes("乌鸦"), false);
  assert.equal(zeroCrowRecall.cues.includes("作物"), false);

  const crowRecall = composeTurnRecallContext({
    inputs: [],
    snapshot: {
      snapshot: world as unknown as Snapshot,
      revision: 34,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
    },
    events: [
      fact({
        kind: "world_fact",
        eventId: "cf_loss",
        semanticKind: "crop_field_ledger",
        payload: { day: 4, lost: 2, lostToCrow: 1, lostUnattributed: 1 },
        revision: 34,
      }),
    ],
    locale: "zh-CN",
  });
  assert.ok(crowRecall.cues.includes("乌鸦"));
  assert.ok(crowRecall.cues.includes("作物"));
});

test("composeTurnRecallContext extracts wearable and low-stamina cues from Track C edges and partner_presence_edge without polluting scene cues", () => {
  const town = {
    revision: 40,
    location: "Town",
    tile: { x: 20, y: 30 },
    timeOfDay: 1120,
    dayOfMonth: 8,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    actionable: true,
    cropTargets: [],
    otherFarmers: [
      {
        playerId: "2002",
        location: "Town",
        x: 21,
        y: 30,
        name: "MockPlayer",
        facing: "west",
        heldQualifiedItemId: "none",
        heldDisplayName: "none",
        doing: "idle",
        emote: "none",
        hatDisplayName: "none",
        shirtDisplayName: "none",
        pantsDisplayName: "none",
        bootsDisplayName: "none",
        staminaBand: "normal",
        caughtDisplayName: "none",
        witnessedNpcEvents: [],
      },
    ],
    villagerWhereabouts: [],
  } as unknown as Snapshot;

  const recall = composeTurnRecallContext({
    inputs: [],
    snapshot: { snapshot: town, revision: 40, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    pendingEdges: [
      {
        atMs: 1_000,
        actor: "MockPlayer",
        kind: "outfit",
        detail: "服装 未穿->条纹水手服、农夫裤、太空靴",
        postValues: ["条纹水手服", "农夫裤", "太空靴"],
      },
      {
        atMs: 1_000,
        actor: "MockPlayer",
        kind: "exertion",
        detail: "体力 normal->low",
        to: "low",
        postValues: ["low"],
      },
    ],
    events: [
      fact({
        kind: "world_fact",
        eventId: "partner_edges_1",
        semanticKind: "partner_presence_edge",
        payload: {
          kind: "partner_presence_edge",
          edges: ["MockPlayer 帽子 未戴->草帽", "MockPlayer 体力 充足(normal)->偏低(low)"],
        },
        gameTime: "1120",
        revision: 40,
      }),
    ],
    locale: "zh-CN",
  });

  for (const cue of ["草帽", "条纹水手服", "农夫裤", "太空靴", "体力低"]) {
    assert.ok(recall.cues.includes(cue), `expected cue ${cue} in ${JSON.stringify(recall.cues)}`);
  }
  assert.equal(recall.cues.includes("normal"), false);
  for (const cue of ["草帽", "条纹水手服", "农夫裤", "太空靴", "体力低"]) {
    assert.equal(recall.sceneCues.includes(cue), false, `wearable/stamina cue ${cue} must not pollute sceneCues`);
  }

  const quietFarmer = composeTurnRecallContext({
    inputs: [],
    snapshot: { snapshot: town, revision: 41, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    pendingEdges: [
      {
        atMs: 2_000,
        actor: "MockPlayer",
        kind: "outfit",
        detail: "帽子 草帽->未戴",
        to: "未戴",
        postValues: ["none", "not_measured", "unknown", "未戴", "未穿"],
      },
      {
        atMs: 2_000,
        actor: "MockPlayer",
        kind: "exertion",
        detail: "体力 low->normal",
        to: "normal",
        postValues: ["normal"],
      },
    ],
    events: [
      fact({
        kind: "world_fact",
        eventId: "partner_edges_2",
        semanticKind: "partner_presence_edge",
        payload: {
          kind: "partner_presence_edge",
          edges: ["MockPlayer 帽子 草帽->未戴", "MockPlayer 体力 偏低(low)->充足(normal)"],
        },
        gameTime: "1130",
        revision: 41,
      }),
    ],
    locale: "zh-CN",
  });
  for (const omitted of ["none", "not_measured", "unknown", "normal", "未戴", "未穿", "草帽", "体力低"]) {
    assert.equal(
      quietFarmer.cues.includes(omitted),
      false,
      `absent/neutral wearable or stamina value ${omitted} must not become a cue: ${JSON.stringify(quietFarmer.cues)}`,
    );
  }
});

test("routine modal_dismissed and idle chair hook candidates are trimmed from <world-facts> while actionable notices remain", () => {
  const brief = composeFactBrief({
    inputs: [],
    snapshot: { snapshot: world, revision: 50, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    events: [
      fact({
        kind: "world_fact",
        eventId: "modal_gone_1",
        semanticKind: "modal_dismissed",
        payload: { kind: "modal_dismissed", modalType: "ShippingMenu" },
        gameTime: "0600",
        revision: 50,
      }),
      fact({
        kind: "world_fact",
        eventId: "hook_idle_chair",
        semanticKind: "hook_candidate",
        payload: {
          kind: "hook_candidate",
          point: "on_idle_tick",
          actionId: "sit_seat",
          evidence: "point=on_idle_tick;priority=1;candidates=1;scan_hz=5",
        },
        gameTime: "0600",
        revision: 50,
      }),
      fact({
        kind: "world_fact",
        eventId: "notice_late",
        semanticKind: "native_notice",
        payload: { kind: "native_notice", notice: "It is getting late." },
        gameTime: "2200",
        revision: 50,
      }),
      fact({
        kind: "world_fact",
        eventId: "partner_edge_mix",
        semanticKind: "partner_presence_edge",
        payload: { kind: "partner_presence_edge", edges: ["MockPlayer 帽子 未戴->草帽"] },
        gameTime: "2200",
        revision: 50,
      }),
    ],
    locale: "zh-CN",
  });
  const section = brief.slice(brief.indexOf("<world-facts>"), brief.indexOf("</world-facts>"));
  assert.equal(section.includes("modal_dismissed"), false, `raw modal_dismissed noise must be trimmed: ${section}`);
  assert.equal(section.includes("找张椅子坐下"), false, `idle chair hook noise must be trimmed: ${section}`);
  assert.match(section, /It is getting late\./u, "actionable notices remain");
  assert.match(section, /MockPlayer 帽子 未戴->草帽/u, "partner_presence_edge stays crisp");
});

test("composeFactBrief renders retainedCropLoss beside newer snapshots without stale_because warning", () => {
  const brief = composeFactBrief({
    inputs: [],
    snapshot: {
      snapshot: {
        revision: 15,
        location: "Farm",
        tile: { x: 64, y: 15 },
        timeOfDay: 750,
        dayOfMonth: 5,
        seasonIndex: 0,
        year: 1,
        weather: "sunny",
        actionable: true,
        cropTargets: [],
      } as unknown as Snapshot,
      revision: 15,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
    },
    events: [
      fact({
        kind: "world_fact",
        eventId: "notice_morning_yard",
        semanticKind: "native_notice",
        payload: { kind: "native_notice", notice: "Yard check." },
        gameTime: "0750",
        revision: 15,
      }),
    ],
    retainedCropLoss: fact({
      kind: "world_fact",
      eventId: "crop_field_ledger_day_4",
      semanticKind: "crop_field_ledger",
      payload: { day: 4, lost: 2, lostToCrow: 1, lostUnattributed: 1 },
      gameTime: "0620",
      revision: 11,
    }),
    locale: "zh-CN",
  });
  const worldStateSection = brief.slice(brief.indexOf("<world-state>"), brief.indexOf("</world-state>"));
  assert.match(worldStateSection, /昨天地里少了 2 株（乌鸦 1 · 不明 1）/u);
  const section = brief.slice(brief.indexOf("<world-facts>"), brief.indexOf("</world-facts>"));
  assert.match(section, /昨天地里少了 2 株（乌鸦 1 · 不明 1）/u);
  assert.equal(section.includes("stale_because="), false, `retained crop loss must not warn stale: ${section}`);
});
